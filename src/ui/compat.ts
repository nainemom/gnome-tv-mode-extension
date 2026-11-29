/**
 * The few GNOME Shell APIs that differ between the supported versions
 * (metadata.json's shell-version). The types are GNOME's newest; older
 * versions are described here.
 */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import Meta from 'gi://Meta';
import type St from 'gi://St';
import {PACKAGE_VERSION} from 'resource:///org/gnome/shell/misc/config.js';

export const SHELL_MAJOR = Number.parseInt(PACKAGE_VERSION, 10);

/** St.BoxLayout got 'orientation' in GNOME 48; before that it was 'vertical'. */
export function verticalBox(): Partial<St.BoxLayout.ConstructorProps> {
    return SHELL_MAJOR >= 48 ? {orientation: Clutter.Orientation.VERTICAL} : {vertical: true};
}

/** Meta.Window's maximize API before GNOME 49 (mutter 16 and older). */
interface WindowBefore49 {
    get_maximized(): Meta.MaximizeFlags;
    maximize(directions: Meta.MaximizeFlags): void;
    unmaximize(directions: Meta.MaximizeFlags): void;
}

const MAXIMIZE_TAKES_FLAGS = SHELL_MAJOR < 49;

function before49(win: Meta.Window): WindowBefore49 {
    return win as unknown as WindowBefore49;
}

/** Maximized both ways. */
export function isMaximized(win: Meta.Window): boolean {
    return MAXIMIZE_TAKES_FLAGS
        ? before49(win).get_maximized() === Meta.MaximizeFlags.BOTH
        : win.is_maximized();
}

export function maximize(win: Meta.Window): void {
    if (MAXIMIZE_TAKES_FLAGS) before49(win).maximize(Meta.MaximizeFlags.BOTH);
    else win.maximize();
}

export function unmaximize(win: Meta.Window): void {
    if (MAXIMIZE_TAKES_FLAGS) before49(win).unmaximize(Meta.MaximizeFlags.BOTH);
    else win.unmaximize();
}

/**
 * Gio.DesktopAppInfo moved to GioUnix (GLib 2.86); older GLib only has the
 * Gio one.
 */
export const DesktopAppInfo: typeof GioUnix.DesktopAppInfo =
    (GioUnix as Partial<typeof GioUnix>).DesktopAppInfo ??
    (Gio as unknown as {DesktopAppInfo: typeof GioUnix.DesktopAppInfo}).DesktopAppInfo;

/**
 * St.ButtonMask's values are ONE/TWO/THREE before GNOME 51 and
 * PRIMARY/MIDDLE/SECONDARY since; the numbers are the same.
 */
export const ALL_MOUSE_BUTTONS = (1 | 2 | 4) as St.ButtonMask;

/**
 * Clutter.get_default_backend() is gone in GNOME 51 (the typings still
 * list it); the stage's context has the backend there.
 */
const legacyClutter = Clutter as unknown as {get_default_backend?: () => Clutter.Backend};

export function defaultSeat(): Clutter.Seat {
    const backend = legacyClutter.get_default_backend?.() ?? global.stage.context.get_backend();
    return backend.get_default_seat();
}
