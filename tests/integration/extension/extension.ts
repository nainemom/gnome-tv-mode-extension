/**
 * Integration tests for TV mode, run from inside a real GNOME Shell.
 *
 * This extension is enabled next to TV mode in a headless shell (see
 * ../in-container.sh). Once the shell has started it drives TV mode the way
 * a person would, with a virtual keyboard and real apps, checks the shell's
 * state after each step, writes the results to $TVMODE_TEST_RESULTS and
 * quits the shell.
 */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import type Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const UUID = 'tvmode@nainemom.github.io';
const SCHEMA = 'org.gnome.shell.extensions.tvmode';
const TEST_APP = 'tvmode.test.App';
const FIXED_APP = 'tvmode.test.Fixed';
const X11_APP = 'tvmode.test.X11';
const WEB_APP = 'tvmode.test.WebApp';
const SITE_APP = 'tvmode.test.SiteApp';
const PREFS_APP = 'org.gnome.Shell.Extensions';
const BUTTON_LAYOUT = 'appmenu:minimize,close'; // set by in-container.sh
/** ExtensionState.ENABLED, called ACTIVE since GNOME 48. */
const EXTENSION_ACTIVE = 1;

interface Result {
    name: string;
    ok: boolean;
    ms: number;
    error?: string;
}

// ---- Helpers ----

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

/** Waits until `check` returns a value that isn't null/undefined/false. */
async function waitFor<T>(
    what: string,
    check: () => T | null | undefined | false,
    timeout = 10000,
): Promise<T> {
    const end = GLib.get_monotonic_time() + timeout * 1000;
    for (;;) {
        const value = check();
        if (value !== null && value !== undefined && value !== false) return value;
        if (GLib.get_monotonic_time() > end) throw new Error(`timed out waiting for ${what}`);
        await sleep(50);
    }
}

function assert(condition: boolean, message: string): asserts condition {
    if (!condition) throw new Error(message);
}

function descendants(root: Clutter.Actor): Clutter.Actor[] {
    return root.get_children().flatMap(child => [child, ...descendants(child)]);
}

function hasClass(actor: Clutter.Actor, name: string): actor is St.Widget {
    return actor instanceof St.Widget && actor.has_style_class_name(name);
}

function home(): St.Widget | null {
    return Main.layoutManager._backgroundGroup.get_children().find(a => hasClass(a, 'tvmode-home')) ?? null;
}

function labelText(actor: Clutter.Actor): string[] {
    return descendants(actor).flatMap(a => (a instanceof St.Label ? [a.text] : []));
}

/** The home tile that shows `text` (an app name or window title). */
function tile(text: string, styleClass = 'tvmode-tile'): St.Widget | null {
    const root = home();
    if (!root) return null;
    return (
        descendants(root).find(
            (a): a is St.Widget => hasClass(a, styleClass) && labelText(a).includes(text),
        ) ?? null
    );
}

function focusIsOnHome(): boolean {
    const focus = global.stage.key_focus;
    const root = home();
    return focus !== null && (root?.contains(focus) ?? false);
}

function windowsOf(appId: string): Meta.Window[] {
    return global.display
        .get_tab_list(Meta.TabList.NORMAL_ALL, null)
        .filter(win => win.get_gtk_application_id() === appId || win.get_wm_class() === appId);
}

function windowActor(win: Meta.Window): Meta.WindowActor | null {
    const actor = win.get_compositor_private();
    return actor instanceof Meta.WindowActor ? actor : null;
}

function describe(rect: Mtk.Rectangle): string {
    return `${rect.width}x${rect.height}+${rect.x}+${rect.y}`;
}

// Clutter.get_default_backend() is gone in GNOME 51; the stage's context has the backend there.
const legacyClutter = Clutter as unknown as {get_default_backend?: () => Clutter.Backend};
// Made on first use, not at import: one made while the shell is still
// starting up can stay dead for the whole run (seen on GNOME 46).
let keyboard: Clutter.VirtualInputDevice | null = null;

function virtualKeyboard(): Clutter.VirtualInputDevice {
    keyboard ??= (legacyClutter.get_default_backend?.() ?? global.stage.context.get_backend())
        .get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    return keyboard;
}

/** Presses the keys in order, then lets go in reverse (a shortcut). */
async function press(...keyvals: number[]): Promise<void> {
    const device = virtualKeyboard();
    for (const keyval of keyvals) {
        device.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.PRESSED);
        await sleep(30);
    }
    for (const keyval of [...keyvals].reverse()) {
        device.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.RELEASED);
        await sleep(30);
    }
}

/** Holds the key down for `ms`, then lets go. */
async function hold(keyval: number, ms: number): Promise<void> {
    const device = virtualKeyboard();
    device.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.PRESSED);
    await sleep(ms);
    device.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.RELEASED);
    await sleep(30);
}

function tvSettings(): Gio.Settings {
    const path = Main.extensionManager.lookup(UUID).path;
    assert(path !== null, 'TV mode has no path');
    const source = Gio.SettingsSchemaSource.new_from_directory(
        `${path}/schemas`,
        Gio.SettingsSchemaSource.get_default(),
        false,
    );
    const schema = source.lookup(SCHEMA, false);
    assert(schema !== null, `schema ${SCHEMA} not found`);
    return new Gio.Settings({settings_schema: schema});
}

const wmPrefs = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});

/** The window, once TV mode showed it (it hides new windows until they're fitted). */
async function shownWindow(appId: string): Promise<Meta.Window> {
    // Starting an app can be slow in CI: a generous timeout.
    const win = await waitFor(`a window of ${appId}`, () => windowsOf(appId)[0], 30000);
    await waitFor(`${appId} to be shown`, () => windowActor(win)?.opacity === 255 && !win.minimized);
    return win;
}

/** True when the window has its black backdrop right below it. */
function hasBackdrop(win: Meta.Window): boolean {
    const actor = windowActor(win);
    const siblings = actor?.get_parent()?.get_children() ?? [];
    const below = actor ? siblings[siblings.indexOf(actor) - 1] : undefined;
    return below !== undefined && hasClass(below, 'tvmode-window-shell');
}

async function closeAll(appId: string): Promise<void> {
    for (const win of windowsOf(appId)) win.delete(global.get_current_time());
    await waitFor(`${appId} to close`, () => windowsOf(appId).length === 0);
}

/** TV mode's quick settings toggle. */
function quickToggle(): {checked: boolean} {
    const extension = Main.extensionManager.lookup(UUID).stateObj as unknown as {
        _indicator: {toggle: {checked: boolean}} | null;
    } | null;
    const toggle = extension?._indicator?.toggle;
    assert(toggle !== undefined, 'TV mode toggle not found');
    return toggle;
}

function tvModeIsOn(): boolean {
    return Main.panel.has_style_class_name('tvmode-panel') && home() !== null;
}

function assertShellRestored(): void {
    assert(!Main.panel.has_style_class_name('tvmode-panel'), 'the top bar still has TV mode style');
    assert(home() === null, 'home is still on the desktop');
    assert(!Object.hasOwn(Main.overview, 'show'), 'the overview is still blocked');
    assert(!Object.hasOwn(Main.wm, '_shouldAnimateActor'), 'window animations are still off');
    assert(Main.layoutManager.panelBox.visible, 'the top bar is hidden');
    const backdrops = descendants(global.window_group).filter(a => hasClass(a, 'tvmode-window-shell'));
    assert(backdrops.length === 0, `${backdrops.length} black backdrops left behind`);
    const layout = wmPrefs.get_string('button-layout');
    assert(layout === BUTTON_LAYOUT, `window buttons not restored: '${layout}'`);
}

// ---- Tests ----

const tests: Array<[string, () => Promise<void>]> = [
    [
        'TV mode loads without errors',
        async () => {
            const ext = Main.extensionManager.lookup(UUID);
            assert(ext !== undefined && ext !== null, 'TV mode is not installed');
            assert(!ext.error, `TV mode failed to load: ${ext.error}`);
            assert(ext.state === EXTENSION_ACTIVE, `TV mode is not active (state ${String(ext.state)})`);
        },
    ],
    [
        'TV mode starts on at login, with the intro',
        async () => {
            await waitFor('TV mode to be on', tvModeIsOn);
            assert(Object.hasOwn(Main.overview, 'show'), 'the overview is not blocked');
            assert(wmPrefs.get_string('button-layout') === ':', 'window buttons are not hidden');
            assert(!Main.overview.visible, 'the overview is showing');
            // The login intro fades out a second after startup.
            await waitFor(
                'the intro to go away',
                () => !descendants(global.stage).some(a => hasClass(a, 'tvmode-intro')),
            );
        },
    ],
    [
        'home lists installed apps by category, with the keyboard on it',
        async () => {
            const app = await waitFor('the test app tile', () => tile('TV Test App'));
            const section = descendants(home() ?? app).find(
                a => hasClass(a, 'tvmode-section') && a.contains(app),
            );
            assert(section !== undefined, 'tile is in no section');
            assert(labelText(section)[0] === 'Games', `tile is in '${labelText(section)[0]}', not Games`);
            assert(tile('TV Fixed Size App') !== null, 'the Productivity & Tools app is missing');
            await waitFor('keyboard focus on home', focusIsOnHome);
        },
    ],
    [
        'Enter on a tile opens the app maximized, on a black backdrop',
        async () => {
            const appTile = await waitFor('the test app tile', () => tile('TV Test App'));
            appTile.grab_key_focus();
            await press(Clutter.KEY_Return);

            const win = await shownWindow(TEST_APP);
            const area = win.get_work_area_current_monitor();
            await waitFor(`maximized window (work area ${describe(area)})`, () => {
                const frame = win.get_frame_rect();
                return frame.width === area.width && frame.height === area.height;
            });
            assert(hasBackdrop(win), 'no black backdrop below the window');
            await waitFor('the top bar to hide', () => !Main.layoutManager.panelBox.visible);
        },
    ],
    [
        'Hide shortcut (remote Home button) minimizes the app and shows home',
        async () => {
            const [win] = windowsOf(TEST_APP);
            assert(win !== undefined, 'test app is not open');
            await press(Clutter.KEY_HomePage);
            await waitFor('the window to minimize', () => win.minimized);
            await waitFor('the top bar to show', () => Main.layoutManager.panelBox.visible);
            await waitFor('keyboard focus on the window tile', () => {
                const focus = global.stage.key_focus;
                return focusIsOnHome() && focus !== null && hasClass(focus, 'tvmode-window-tile');
            });
        },
    ],
    [
        'Back (Escape) on home brings the app back',
        async () => {
            const [win] = windowsOf(TEST_APP);
            assert(win !== undefined, 'test app is not open');
            await press(Clutter.KEY_Escape);
            await waitFor(
                'the window to come back',
                () => !win.minimized && global.display.focus_window === win,
            );
        },
    ],
    [
        'the Super key also minimizes the app and shows home',
        async () => {
            const [win] = windowsOf(TEST_APP);
            assert(win !== undefined, 'test app is not open');
            await press(Clutter.KEY_Super_L);
            await waitFor('the window to minimize', () => win.minimized);
            await waitFor('keyboard focus on home', focusIsOnHome);
            await press(Clutter.KEY_Escape);
            await waitFor(
                'the window to come back',
                () => !win.minimized && global.display.focus_window === win,
            );
        },
    ],
    [
        'holding Enter on an open app’s tile opens its menu: Show and Quit',
        async () => {
            const [win] = windowsOf(TEST_APP);
            assert(win !== undefined, 'test app is not open');
            await press(Clutter.KEY_HomePage);
            await waitFor('the window to minimize', () => win.minimized);
            await waitFor('keyboard focus on the window tile', () => {
                const focus = global.stage.key_focus;
                return focusIsOnHome() && focus !== null && hasClass(focus, 'tvmode-window-tile');
            });
            await hold(Clutter.KEY_Return, 800);
            await waitFor('the menu to open', () => global.stage.get_grab_actor());
            const items = descendants(Main.uiGroup)
                .filter(a => hasClass(a, 'popup-menu-item') && a.mapped)
                .map(a => labelText(a).filter(Boolean).join(' '));
            assert(
                items.length === 2 && items[0] === 'Show' && items[1] === 'Quit',
                `menu items: ${JSON.stringify(items)}`,
            );
            await press(Clutter.KEY_Return); // Show, the focused first item
            await waitFor(
                'the window to come back',
                () => !win.minimized && global.display.focus_window === win,
            );
        },
    ],
    [
        'closing the app puts the keyboard back on home',
        async () => {
            await closeAll(TEST_APP);
            await waitFor('keyboard focus back on home', focusIsOnHome);
        },
    ],
    [
        'the title bar GNOME draws for an X11 app is removed',
        async () => {
            const app = Shell.AppSystem.get_default().lookup_app(`${X11_APP}.desktop`);
            assert(app !== null, 'X11 test app not installed');
            app.activate();
            const win = await shownWindow(X11_APP);
            assert(
                win.get_client_type() === Meta.WindowClientType.X11,
                'the X11 test app is not running on X11',
            );
            await waitFor('the title bar to go', () => !win.decorated);
            // ...and to stay gone once the window is maximized and settled.
            const area = win.get_work_area_current_monitor();
            await waitFor('the window to be maximized', () => {
                const frame = win.get_frame_rect();
                return frame.width === area.width && frame.height === area.height;
            });
            await sleep(1000);
            assert(!win.decorated, 'the title bar came back');
            await closeAll(X11_APP);
        },
    ],
    ...(
        [
            ['a browser web app (PWA)', WEB_APP, 'chrome-agimnkijcaahngcdmfeangaknmldooml-Default'],
            ['a site opened as an app (--app=URL)', SITE_APP, 'brave-google.com__-Default'],
        ] as const
    ).map(([kind, appId, windowAppId]): [string, () => Promise<void>] => [
        `${kind} goes fullscreen, its title bar with it`,
        async () => {
            const app = Shell.AppSystem.get_default().lookup_app(`${appId}.desktop`);
            assert(app !== null, `${appId} test app not installed`);
            app.activate();
            const win = await shownWindow(appId);
            await waitFor(
                `the app id ${windowAppId} (is '${win.get_wm_class()}')`,
                () => win.get_wm_class() === windowAppId,
            );
            const monitor = global.display.get_monitor_geometry(win.get_monitor());
            await waitFor(`a fullscreen window (monitor ${describe(monitor)})`, () => {
                const frame = win.get_frame_rect();
                return (
                    win.is_fullscreen() && frame.width === monitor.width && frame.height === monitor.height
                );
            });
            assert(hasBackdrop(win), 'no black backdrop below the web app');
            await closeAll(appId);
        },
    ]),
    [
        'a window that can’t be maximized is centered',
        async () => {
            const app = Shell.AppSystem.get_default().lookup_app(`${FIXED_APP}.desktop`);
            assert(app !== null, 'fixed-size test app not installed');
            app.activate();
            const win = await shownWindow(FIXED_APP);
            await waitFor('the window to be centered', () => {
                const area = win.get_work_area_current_monitor();
                const frame = win.get_frame_rect();
                return (
                    frame.width < area.width &&
                    Math.abs(frame.x - (area.x + (area.width - frame.width) / 2)) <= 1 &&
                    Math.abs(frame.y - (area.y + (area.height - frame.height) / 2)) <= 1
                );
            });
            await closeAll(FIXED_APP);
        },
    ],
    [
        'preferences open in the Extensions app, in front with the keyboard',
        async () => {
            // Opened by the shell over D-Bus, not launched from a tile: the
            // window comes without the token that lets it take the focus.
            await waitFor('keyboard focus on home', focusIsOnHome);
            Main.extensionManager.openExtensionPrefs(UUID, '', {});
            const win = await shownWindow(PREFS_APP);
            assert(win.get_title() === 'TV Mode', `prefs window is titled '${win.get_title()}'`);
            await waitFor('the prefs window to have the focus', () => global.display.focus_window === win);
            await waitFor('a black backdrop below the prefs window', () => hasBackdrop(win));
            await waitFor('the top bar to hide', () => !Main.layoutManager.panelBox.visible);
            // Arrow keys belong to the app now, not to the hidden home.
            await press(Clutter.KEY_Right);
            assert(!focusIsOnHome(), 'an arrow key moved the focus around home');
            assert(global.display.focus_window === win, 'the prefs window lost the focus');
            await waitFor('the prefs window in Open Apps', () => tile('TV Mode', 'tvmode-window-tile'));
            // Errors building the page are logged (and fail the run).
            await sleep(1000);
        },
    ],
    [
        'remote shortcuts work on the preferences window',
        async () => {
            const [win] = windowsOf(PREFS_APP);
            assert(win !== undefined, 'the prefs window is not open');
            await press(Clutter.KEY_HomePage);
            // Mutter won't minimize a dialog: TV mode hides it instead.
            await waitFor('the prefs window to hide', () => windowActor(win)?.visible === false);
            await waitFor('the top bar to show', () => Main.layoutManager.panelBox.visible);
            // Still an open app: listed in Open Apps, with the keyboard on it.
            await waitFor('keyboard focus on the prefs window tile', () => {
                const focus = global.stage.key_focus;
                const prefsTile = tile('TV Mode', 'tvmode-window-tile');
                return focusIsOnHome() && prefsTile !== null && focus === prefsTile;
            });

            // Another app, opened and sent home too: Mutter hands the focus
            // to the next window, the hidden prefs. Home must stay.
            const appTile = await waitFor('the test app tile', () => tile('TV Test App'));
            appTile.grab_key_focus();
            await press(Clutter.KEY_Return);
            const other = await shownWindow(TEST_APP);
            await waitFor('the test app to have the focus', () => global.display.focus_window === other);
            await press(Clutter.KEY_HomePage);
            await waitFor('the test app to minimize', () => other.minimized);
            await sleep(500);
            assert(windowActor(win)?.visible === false, 'the hidden prefs window came back');
            assert(global.display.focus_window !== win, 'the hidden prefs window has the focus');
            await waitFor('keyboard focus on home', focusIsOnHome);
            // Same when that app closes.
            await closeAll(TEST_APP);
            await sleep(500);
            assert(windowActor(win)?.visible === false, 'the hidden prefs window came back on close');
            await waitFor('keyboard focus on home', focusIsOnHome);

            await press(Clutter.KEY_Escape);
            await waitFor(
                'the prefs window to come back',
                () => windowActor(win)?.visible === true && global.display.focus_window === win,
            );
            await closeAll(PREFS_APP);
            await waitFor('keyboard focus back on home', focusIsOnHome);
        },
    ],
    [
        'turning the toggle off turns TV mode off and restores the shell',
        async () => {
            const app = Shell.AppSystem.get_default().lookup_app(`${TEST_APP}.desktop`);
            assert(app !== null, 'test app not installed');
            app.activate();
            const win = await shownWindow(TEST_APP);
            quickToggle().checked = false;
            await waitFor('TV mode to turn off', () => !tvModeIsOn());
            assertShellRestored();
            assert(!tvSettings().get_boolean('active'), 'TV mode is still saved as on');
            // TV mode maximized it, so it gives the window its size back.
            await waitFor('the window to be unmaximized', () => {
                const frame = win.get_frame_rect();
                return frame.width < win.get_work_area_current_monitor().width;
            });
            await closeAll(TEST_APP);
        },
    ],
    [
        'disabling and enabling the extension, with TV mode on',
        async () => {
            const settings = tvSettings();
            settings.set_boolean('active', true);
            Main.extensionManager.disableExtension(UUID);
            await waitFor(
                'TV mode to unload',
                () => Main.extensionManager.lookup(UUID).state !== EXTENSION_ACTIVE,
            );
            Main.extensionManager.enableExtension(UUID);
            await waitFor('TV mode to turn on again', tvModeIsOn);
            await sleep(1500); // the intro
            Main.extensionManager.disableExtension(UUID);
            await waitFor('TV mode to turn off', () => !tvModeIsOn());
            assertShellRestored();
        },
    ],
];

async function runTests(): Promise<Result[]> {
    const results: Result[] = [];
    for (const [name, test] of tests) {
        const start = GLib.get_monotonic_time();
        try {
            await test();
            results.push({name, ok: true, ms: Math.round((GLib.get_monotonic_time() - start) / 1000)});
        } catch (e) {
            const error = e instanceof Error ? `${e.message}\n${e.stack ?? ''}`.trim() : String(e);
            results.push({
                name,
                ok: false,
                ms: Math.round((GLib.get_monotonic_time() - start) / 1000),
                error,
            });
        }
    }
    return results;
}

function writeResults(results: Result[]): void {
    const path = GLib.getenv('TVMODE_TEST_RESULTS');
    if (!path) return;
    const file = Gio.File.new_for_path(path);
    file.replace_contents(
        new TextEncoder().encode(JSON.stringify(results, null, 2)),
        null,
        false,
        Gio.FileCreateFlags.REPLACE_DESTINATION,
        null,
    );
}

export default class TestRunner extends Extension {
    private _started = false;

    override enable(): void {
        if (this._started) return;
        this._started = true;
        const run = (): void => {
            runTests()
                .catch((e: unknown): Result[] => [{name: 'test runner', ok: false, ms: 0, error: String(e)}])
                .then(results => {
                    writeResults(results);
                    global.context.terminate();
                });
        };
        if (Main.layoutManager._startingUp) {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                run();
            });
        } else {
            run();
        }
    }

    override disable(): void {
        // Runs once; the shell quits when the tests are done.
    }
}
