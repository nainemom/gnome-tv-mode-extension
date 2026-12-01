import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {
    APPIMAGE_HEADER_SIZE,
    CHROMIUM_MARKERS,
    ELECTRON_NO_TITLE_BAR,
    findExecProgram,
    insertAfterProgram,
    isAppImageHeader,
    scriptPaths,
} from '../lib/exec.js';
import {DesktopAppInfo} from './compat.js';

/**
 * Dialogs with no parent window are an app's main window in all but name:
 * GNOME's Extensions app shows extension preferences that way (a modal
 * dialog whose parent is the shell, not a window).
 */
const APP_WINDOW_TYPES: readonly Meta.WindowType[] = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
];

/** Regular app windows (no child dialogs, popups, or skip-taskbar windows). */
export function isAppWindow(win: Meta.Window): boolean {
    return APP_WINDOW_TYPES.includes(win.get_window_type()) && !win.get_transient_for() && !win.skip_taskbar;
}

const MAX_SCRIPT_SIZE = 64 * 1024;
/** A probe that takes longer than this is given up on (not Electron). */
const APPIMAGE_PROBE_TIMEOUT = 5; // seconds
const electronApps = new Map<string, boolean>(); // app id -> is Electron

/** A program name or path, with symlinks followed (/usr/bin/slack -> /usr/lib/slack/slack). */
function resolveProgram(program: string): string | null {
    let path = GLib.path_is_absolute(program) ? program : GLib.find_program_in_path(program);
    for (let i = 0; path && i < 16; i++) {
        let target: string;
        try {
            target = GLib.file_read_link(path);
        } catch {
            break; // not a symlink
        }
        path = GLib.canonicalize_filename(target, GLib.path_get_dirname(path));
    }
    return path;
}

function isChromiumDir(dir: string): boolean {
    return CHROMIUM_MARKERS.some(name =>
        GLib.file_test(GLib.build_filenamev([dir, name]), GLib.FileTest.EXISTS),
    );
}

/** A program that sits next to Chromium's files (an Electron binary). */
function isElectronBinary(program: string): boolean {
    const path = resolveProgram(program);
    return (
        !!path && GLib.file_test(path, GLib.FileTest.IS_REGULAR) && isChromiumDir(GLib.path_get_dirname(path))
    );
}

/** The file's contents, read without blocking the shell. */
function loadContents(file: Gio.File): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
        file.load_contents_async(null, (_source, result) => {
            try {
                resolve(file.load_contents_finish(result)[1]);
            } catch (e) {
                reject(e);
            }
        });
    });
}

/** The first bytes of a file, or none if it can't be read. */
function readHeader(path: string): Uint8Array {
    try {
        const stream = Gio.File.new_for_path(path).read(null);
        try {
            return stream.read_bytes(APPIMAGE_HEADER_SIZE, null).toArray();
        } finally {
            stream.close(null);
        }
    } catch {
        return new Uint8Array();
    }
}

/** Deletes a folder and everything in it. */
function deleteTree(file: Gio.File): void {
    try {
        const children = file.enumerate_children(
            'standard::name',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            null,
        );
        for (let info = children.next_file(null); info; info = children.next_file(null))
            deleteTree(file.get_child(info.get_name()));
        children.close(null);
    } catch {
        // not a folder
    }
    try {
        file.delete(null);
    } catch {
        // already gone
    }
}

/**
 * An AppImage with Electron inside: asks the AppImage to extract just
 * Chromium's marker file (it can, without mounting; a few ms) into a
 * temporary folder, and looks for it there.
 */
async function isElectronAppImage(path: string): Promise<boolean> {
    const dir = Gio.File.new_for_path(GLib.dir_make_tmp('tvmode-probe-XXXXXX'));
    const cancellable = new Gio.Cancellable();
    const timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, APPIMAGE_PROBE_TIMEOUT, () => {
        cancellable.cancel();
        return GLib.SOURCE_REMOVE;
    });
    try {
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
        });
        launcher.set_cwd(dir.get_path() ?? '/');
        const marker = CHROMIUM_MARKERS[0] ?? '';
        const proc = launcher.spawnv([path, '--appimage-extract', marker]);
        await new Promise<void>(resolve => {
            proc.wait_async(cancellable, (_p, result) => {
                try {
                    proc.wait_finish(result);
                } catch {
                    proc.force_exit(); // timed out
                }
                resolve();
            });
        });
        return dir.get_child('squashfs-root').get_child(marker).query_exists(null);
    } catch {
        return false;
    } finally {
        GLib.source_remove(timeoutId);
        deleteTree(dir);
    }
}

async function isElectronProgram(program: string): Promise<boolean> {
    const path = resolveProgram(program);
    if (!path || !GLib.file_test(path, GLib.FileTest.IS_REGULAR)) return false;
    if (isChromiumDir(GLib.path_get_dirname(path))) return true;
    if (isAppImageHeader(readHeader(path))) return isElectronAppImage(path);

    // A launcher script (like /usr/bin/code): check the paths it mentions.
    try {
        const file = Gio.File.new_for_path(path);
        if (file.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size() > MAX_SCRIPT_SIZE)
            return false;
        const bytes = await loadContents(file);
        return scriptPaths(new TextDecoder().decode(bytes)).some(candidate =>
            GLib.file_test(candidate, GLib.FileTest.IS_DIR)
                ? isChromiumDir(candidate)
                : isElectronBinary(candidate),
        );
    } catch {
        return false;
    }
}

/**
 * Start an app (or bring it up when already running). Electron apps that
 * aren't running yet are started with their title bar turned off.
 */
export async function launchApp(app: Shell.App): Promise<void> {
    const info = app.get_app_info();
    try {
        const filename = info?.get_filename();
        if (info && filename && app.state === Shell.AppState.STOPPED) {
            const exec = info.get_string('Exec') ?? '';
            const found = findExecProgram(exec);
            const id = app.get_id();
            if (found && !electronApps.has(id)) electronApps.set(id, await isElectronProgram(found.program));
            if (found && electronApps.get(id)) {
                const keyfile = new GLib.KeyFile();
                keyfile.load_from_file(filename, GLib.KeyFileFlags.NONE);
                keyfile.set_string(
                    'Desktop Entry',
                    'Exec',
                    insertAfterProgram(exec, found, ELECTRON_NO_TITLE_BAR),
                );
                DesktopAppInfo.new_from_keyfile(keyfile).launch([], global.create_app_launch_context(0, -1));
                return;
            }
        }
    } catch (e) {
        console.warn(`[tvmode] could not start ${app.get_id()} without its title bar: ${String(e)}`);
    }
    app.activate();
}
