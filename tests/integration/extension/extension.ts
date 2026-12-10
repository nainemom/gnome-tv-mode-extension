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

function describe(rect: Pick<Mtk.Rectangle, 'x' | 'y' | 'width' | 'height'>): string {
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

/**
 * Key events carry the times the test means, not the times they are sent:
 * the test runs inside the shell, so a busy shell sends them late (a 30 ms
 * tap would arrive as a long hold). A real keyboard's events carry the
 * moment the key moved, however late the shell handles them.
 */
const KEY_STEP_US = 30_000;

/** Presses the keys in order, then lets go in reverse (a shortcut). */
async function press(...keyvals: number[]): Promise<void> {
    const device = virtualKeyboard();
    let time = GLib.get_monotonic_time();
    for (const keyval of keyvals) {
        device.notify_keyval(time, keyval, Clutter.KeyState.PRESSED);
        time += KEY_STEP_US;
        await sleep(30);
    }
    for (const keyval of [...keyvals].reverse()) {
        device.notify_keyval(time, keyval, Clutter.KeyState.RELEASED);
        time += KEY_STEP_US;
        await sleep(30);
    }
}

/** Holds the key down for `ms`, then lets go. */
async function hold(keyval: number, ms: number): Promise<void> {
    const device = virtualKeyboard();
    const time = GLib.get_monotonic_time();
    device.notify_keyval(time, keyval, Clutter.KeyState.PRESSED);
    await sleep(ms);
    device.notify_keyval(time + ms * 1000, keyval, Clutter.KeyState.RELEASED);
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

async function waitForFullscreen(win: Meta.Window): Promise<void> {
    const monitor = global.display.get_monitor_geometry(win.get_monitor());
    await waitFor(`a fullscreen window (monitor ${describe(monitor)})`, () => {
        const frame = win.get_frame_rect();
        return win.is_fullscreen() && frame.width === monitor.width && frame.height === monitor.height;
    });
}

/** The Home menu, when it's open. */
function homeMenu(): St.Widget | null {
    return (
        descendants(Main.uiGroup).find((a): a is St.Widget => hasClass(a, 'tvmode-home-menu') && a.mapped) ??
        null
    );
}

/** Presses Home and returns the labels of the Home menu that opens. */
async function openHomeMenu(): Promise<string[]> {
    await press(Clutter.KEY_HomePage);
    const menu = await waitFor('the Home menu to open', homeMenu);
    const items = descendants(menu).filter(
        a => hasClass(a, 'popup-menu-item') && !hasClass(a, 'popup-separator-menu-item'),
    );
    const labels = items.map(a => labelText(a).filter(Boolean).join(' '));
    // Every item has an icon but Cancel.
    const withoutIcon = labels.filter(
        (_label, i) => !descendants(items[i] ?? menu).some(c => c instanceof St.Icon && c.gicon !== null),
    );
    assert(
        JSON.stringify(withoutIcon) === JSON.stringify(['Cancel']),
        `items without an icon: ${JSON.stringify(withoutIcon)}`,
    );
    return labels;
}

/** Opens the Home menu and picks `label` with the keyboard. */
async function pickFromHomeMenu(label: string): Promise<void> {
    const labels = await openHomeMenu();
    assert(labels.includes(label), `no ${label} in the Home menu: ${JSON.stringify(labels)}`);
    const menu = homeMenu();
    const item = menu
        ? descendants(menu).find(a => hasClass(a, 'popup-menu-item') && labelText(a).includes(label))
        : undefined;
    assert(item !== undefined, `${label} item not found`);
    item.grab_key_focus();
    await press(Clutter.KEY_Return);
    await waitFor('the Home menu to close', () => homeMenu() === null);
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
            const layout = wmPrefs.get_string('button-layout');
            assert(layout === BUTTON_LAYOUT, `window buttons changed: '${layout}'`);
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
        'Enter on a tile opens the app fullscreen, on a black backdrop',
        async () => {
            const appTile = await waitFor('the test app tile', () => tile('TV Test App'));
            appTile.grab_key_focus();
            await press(Clutter.KEY_Return);

            const win = await shownWindow(TEST_APP).catch((e: unknown) => {
                // Why it didn't start: where the keys went, and what is open.
                const focus = global.stage.key_focus;
                const windows = global.display
                    .get_tab_list(Meta.TabList.NORMAL_ALL, null)
                    .map(w => w.get_wm_class());
                throw new Error(
                    `${String(e)}; key focus on ${focus ? JSON.stringify(labelText(focus)) : 'nothing'}` +
                        ` (${focus?.constructor.name}), windows ${JSON.stringify(windows)}`,
                );
            });
            await waitForFullscreen(win);
            assert(hasBackdrop(win), 'no black backdrop below the window');
            const layout = wmPrefs.get_string('button-layout');
            assert(layout === BUTTON_LAYOUT, `window buttons changed: '${layout}'`);
            await waitFor('the top bar to hide', () => !Main.layoutManager.panelBox.visible);
        },
    ],
    [
        'a window the user takes out of fullscreen stays that way',
        async () => {
            const [win] = windowsOf(TEST_APP);
            assert(win !== undefined, 'test app is not open');
            win.unmake_fullscreen();
            await waitFor('the window to leave fullscreen', () => !win.is_fullscreen());
            await sleep(1000);
            assert(!win.is_fullscreen(), 'TV mode made the window fullscreen again');
            win.make_fullscreen();
            await waitForFullscreen(win);
        },
    ],
    [
        'Home in an app opens a centered menu: Home Screen, Close, Cancel; Home again closes it',
        async () => {
            const labels = await openHomeMenu();
            assert(
                JSON.stringify(labels) === JSON.stringify(['Home Screen', 'Close', 'Cancel']),
                `menu items: ${JSON.stringify(labels)}`,
            );
            const menu = homeMenu();
            assert(menu !== null, 'the Home menu is gone');
            // Once it has finished opening.
            await sleep(500);
            const monitor = Main.layoutManager.primaryMonitor;
            assert(monitor !== null, 'no primary monitor');
            const [x, y] = menu.get_transformed_position();
            const [width, height] = menu.get_transformed_size();
            const offX = Math.abs(x + width / 2 - (monitor.x + monitor.width / 2));
            const offY = Math.abs(y + height / 2 - (monitor.y + monitor.height / 2));
            assert(
                offX <= 16 && offY <= 16,
                `menu at ${describe({x, y, width, height})}, monitor ${describe(monitor)}`,
            );
            await press(Clutter.KEY_HomePage);
            await waitFor('the Home menu to close', () => homeMenu() === null);
        },
    ],
    [
        'Cancel in the Home menu just closes it',
        async () => {
            const [win] = windowsOf(TEST_APP);
            assert(win !== undefined, 'test app is not open');
            await pickFromHomeMenu('Cancel');
            await sleep(500);
            assert(!win.minimized && windowsOf(TEST_APP).length === 1, 'Cancel did something to the app');
        },
    ],
    [
        'Home Screen in the Home menu minimizes the app and shows home',
        async () => {
            const [win] = windowsOf(TEST_APP);
            assert(win !== undefined, 'test app is not open');
            await pickFromHomeMenu('Home Screen');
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
            await pickFromHomeMenu('Home Screen');
            await waitFor('the window to minimize', () => win.minimized);
            await waitFor('keyboard focus on the window tile', () => {
                const focus = global.stage.key_focus;
                return focusIsOnHome() && focus !== null && hasClass(focus, 'tvmode-window-tile');
            });
            const windowTile = global.stage.key_focus;
            await hold(Clutter.KEY_Return, 800);
            await waitFor('the menu to open', () => global.stage.get_grab_actor()).catch((e: unknown) => {
                // Where the keys went.
                const focus = global.stage.key_focus;
                const state = {
                    focusWindow: global.display.focus_window?.get_wm_class() ?? null,
                    keyFocus: focus ? `${focus.constructor.name} ${JSON.stringify(labelText(focus))}` : null,
                    stillOnTile: focus === windowTile,
                    minimized: win.minimized,
                    holdPending: (windowTile as unknown as {_holdId?: number} | null)?._holdId ?? null,
                    actionMode: Main.actionMode,
                };
                throw new Error(`${String(e)}; ${JSON.stringify(state)}`);
            });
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
        'Close in the Home menu closes the app and puts the keyboard back on home',
        async () => {
            await pickFromHomeMenu('Close');
            await waitFor(`${TEST_APP} to close`, () => windowsOf(TEST_APP).length === 0);
            await waitFor('keyboard focus back on home', focusIsOnHome);
        },
    ],
    [
        'Home on the home screen opens the session menu; Close All Apps closes every app',
        async () => {
            const app = Shell.AppSystem.get_default().lookup_app(`${TEST_APP}.desktop`);
            assert(app !== null, 'test app not installed');
            app.activate();
            await shownWindow(TEST_APP);
            await pickFromHomeMenu('Home Screen');
            await waitFor('keyboard focus on home', focusIsOnHome);

            // The session actions GNOME allows here (in this order), then
            // Close All Apps and Cancel.
            const session = ['Lock', 'Log Out…', 'Restart…', 'Power Off…'];
            const labels = await openHomeMenu();
            const shown = labels.slice(0, -2).map(label => session.indexOf(label));
            assert(
                JSON.stringify(labels.slice(-2)) === JSON.stringify(['Close All Apps', 'Cancel']) &&
                    shown.every((index, i) => index >= 0 && index > (shown[i - 1] ?? -1)),
                `menu items: ${JSON.stringify(labels)}`,
            );
            await press(Clutter.KEY_Escape);
            await waitFor('the Home menu to close', () => homeMenu() === null);

            await pickFromHomeMenu('Close All Apps');
            await waitFor(`${TEST_APP} to close`, () => windowsOf(TEST_APP).length === 0);
            await waitFor('keyboard focus back on home', focusIsOnHome);
        },
    ],
    [
        'an X11 app opens fullscreen and keeps its GNOME-drawn title bar',
        async () => {
            const app = Shell.AppSystem.get_default().lookup_app(`${X11_APP}.desktop`);
            assert(app !== null, 'X11 test app not installed');
            app.activate();
            const win = await shownWindow(X11_APP);
            assert(
                win.get_client_type() === Meta.WindowClientType.X11,
                'the X11 test app is not running on X11',
            );
            await waitForFullscreen(win);
            assert(win.decorated, 'TV mode took the title bar away');
            await closeAll(X11_APP);
        },
    ],
    [
        'a window that can’t be resized keeps its size',
        async () => {
            const app = Shell.AppSystem.get_default().lookup_app(`${FIXED_APP}.desktop`);
            assert(app !== null, 'fixed-size test app not installed');
            app.activate();
            const win = await shownWindow(FIXED_APP);
            await sleep(1000);
            const area = win.get_work_area_current_monitor();
            const frame = win.get_frame_rect();
            assert(!win.is_fullscreen(), 'the fixed-size window is fullscreen');
            assert(frame.width < area.width && frame.height < area.height, `window is ${describe(frame)}`);
            assert(hasBackdrop(win), 'no black backdrop below the window');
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
            await pickFromHomeMenu('Home Screen');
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
            await pickFromHomeMenu('Home Screen');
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
            // TV mode made it fullscreen, so it gives the window its size back
            // (and GNOME shows the top bar again once no window is fullscreen).
            await waitFor('the window to leave fullscreen', () => {
                const frame = win.get_frame_rect();
                return !win.is_fullscreen() && frame.width < win.get_work_area_current_monitor().width;
            });
            await waitFor('the top bar to show', () => Main.layoutManager.panelBox.visible);
            assertShellRestored();
            assert(!tvSettings().get_boolean('active'), 'TV mode is still saved as on');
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
