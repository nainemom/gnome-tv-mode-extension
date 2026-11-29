/* extension.js
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 *
 * TV Mode
 *  - Every app window is forced to its biggest size (maximized, or as big
 *    as it allows and centered) on its own black backdrop. The top bar
 *    is hidden while an app is on screen and comes back on home.
 *  - Home screen: rows of app tiles drawn on the desktop, right above the
 *    wallpaper and below all windows. You see it whenever no window covers
 *    it (all closed or minimized), just like desktop icons:
 *      row 1: the top bar (status icons + clock, right aligned)
 *      row 2: open apps (one tile per window, from all workspaces)
 *      row 3: favorites (via "Add to Favorites" in a tile's menu)
 *      then one row per app category (Games, Development, ...)
 *  - Remote-style shortcuts, editable in the extension's settings:
 *    Back (Shift+Delete), Close app (Home), Home (Shift+Insert) and
 *    Exit TV mode (Shift+Home).
 *  - No overview: the Activities button, Super key, hot corner and
 *    gestures are all turned off. There is only home and the app in front.
 *
 * Windows are never hidden and input is never grabbed: going home just
 * minimizes the windows, and picking a tile brings its app back.
 */
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {AppMenu} from 'resource:///org/gnome/shell/ui/appMenu.js';
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

// Shortcuts work in normal mode and while a menu is open,
// never on the lock screen.
const KEY_MODES = Shell.ActionMode.NORMAL | Shell.ActionMode.POPUP;
const SCROLL_TIME = 200;
const TILE_ICON_SIZE = 76;
// Holding Enter on a tile this long opens its menu.
const MENU_HOLD_TIME = 500;
const WINDOW_TITLE_ICON_SIZE = 24;
// Keep in sync with .tvmode-window-preview's border-radius.
const WINDOW_PREVIEW_RADIUS = 16;
const ROW_SNAP_OFFSET = 40;

// Home screen rows, in order (titles are translated when used). An app goes
// in the first row whose freedesktop categories it has; the rest end up in "Other".
const CATEGORY_ROWS = [
    {title: 'Games', categories: ['Game']},
    {title: 'Media', categories: ['AudioVideo', 'Audio', 'Video']},
    {title: 'Internet', categories: ['Network']},
    {title: 'Development', categories: ['Development']},
    {title: 'Graphics', categories: ['Graphics']},
    {title: 'Office', categories: ['Office']},
    {title: 'Education & Science', categories: ['Education', 'Science']},
    {title: 'Utilities', categories: ['Utility']},
    {title: 'System & Settings', categories: ['System', 'Settings']},
];

const ARROWS = {
    [Clutter.KEY_Up]: [0, -1],
    [Clutter.KEY_Down]: [0, 1],
    [Clutter.KEY_Left]: [-1, 0],
    [Clutter.KEY_Right]: [1, 0],
};

const ACTIVATE_KEYS = [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_ISO_Enter, Clutter.KEY_space];
const BACK_KEYS = [Clutter.KEY_Escape, Clutter.KEY_BackSpace];

// Ease an adjustment so [start, end] (plus margin) is in view. Works from
// the target of a running animation, so fast key repeats don't drift.
function scrollIntoView(adjustment, start, end, margin) {
    const transition = adjustment.get_transition('value');
    const value = transition ? transition.get_interval().peek_final_value() : adjustment.value;
    const maxValue = Math.max(adjustment.lower, adjustment.upper - adjustment.page_size);

    let target = value;
    if (start - margin < value)
        target = start - margin;
    else if (end + margin > value + adjustment.page_size)
        target = end + margin - adjustment.page_size;
    target = Math.clamp(target, adjustment.lower, maxValue);

    if (target !== value) {
        adjustment.ease(target, {
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            duration: SCROLL_TIME,
        });
    }
}

function centerX(actor) {
    const [x] = actor.get_transformed_position();
    const [w] = actor.get_transformed_size();
    return x + w / 2;
}

// Regular app windows (no dialogs, popups, or skip-taskbar windows).
function isAppWindow(win) {
    return win.get_window_type() === Meta.WindowType.NORMAL &&
        !win.get_transient_for() &&
        !win.skip_taskbar;
}

/**
 * Electron (Chromium) apps such as Slack, VS Code or Discord run as native
 * Wayland apps and draw their own title bar (title and a close button);
 * nothing outside the app can take it away. Chromium's
 * WaylandWindowDecorations feature turns it off, but only as a flag given
 * when the app starts, so apps launched from home get it (launchApp).
 */
const ELECTRON_NO_TITLE_BAR = '--disable-features=WaylandWindowDecorations';
// Files every Electron/Chromium build ships next to its executable.
const CHROMIUM_MARKERS = ['chrome_100_percent.pak', 'v8_context_snapshot.bin'];
const MAX_SCRIPT_SIZE = 64 * 1024;
const electronApps = new Map(); // app id -> bool

// A program name or path, with symlinks followed (/usr/bin/slack ->
// /usr/lib/slack/slack).
function resolveProgram(program) {
    let path = GLib.path_is_absolute(program) ? program : GLib.find_program_in_path(program);
    for (let i = 0; path && i < 16; i++) {
        let target;
        try {
            target = GLib.file_read_link(path);
        } catch {
            break; // not a symlink
        }
        path = GLib.canonicalize_filename(target, GLib.path_get_dirname(path));
    }
    return path;
}

function isChromiumDir(dir) {
    return CHROMIUM_MARKERS.some(name =>
        GLib.file_test(GLib.build_filenamev([dir, name]), GLib.FileTest.EXISTS));
}

function isElectronProgram(program, followScripts = true) {
    const path = resolveProgram(program);
    if (!path || !GLib.file_test(path, GLib.FileTest.IS_REGULAR))
        return false;
    if (isChromiumDir(GLib.path_get_dirname(path)))
        return true;
    if (!followScripts)
        return false;

    // A launcher script (like /usr/bin/code): check the paths it mentions.
    try {
        const file = Gio.File.new_for_path(path);
        if (file.query_info('standard::size', 0, null).get_size() > MAX_SCRIPT_SIZE)
            return false;
        const [, bytes] = file.load_contents(null);
        const text = new TextDecoder().decode(bytes);
        if (!text.startsWith('#!'))
            return false;
        for (const [candidate] of text.matchAll(/\/[\w.+/-]+/g)) {
            if (GLib.file_test(candidate, GLib.FileTest.IS_DIR)
                ? isChromiumDir(candidate)
                : isElectronProgram(candidate, false))
                return true;
        }
    } catch {
    }
    return false;
}

// Where the program ends in a desktop file's Exec line (after an
// `env VAR=value ...` prefix), and what the program is.
function findExecProgram(exec) {
    let sawEnv = false;
    for (const match of exec.matchAll(/"(?:\\.|[^"\\])*"|\S+/g)) {
        const token = match[0];
        if (!sawEnv && (token === 'env' || token.endsWith('/env'))) {
            sawEnv = true;
            continue;
        }
        if (sawEnv && !token.startsWith('"') && token.includes('='))
            continue;
        const program = token.startsWith('"') ? token.slice(1, -1).replace(/\\(.)/g, '$1') : token;
        return {program, end: match.index + token.length};
    }
    return null;
}

// Start an app (or bring it up when already running). Electron apps that
// aren't running yet are started with their title bar turned off.
function launchApp(app) {
    const info = app.get_app_info();
    try {
        if (app.state === Shell.AppState.STOPPED && info?.get_filename()) {
            const exec = info.get_string('Exec') ?? '';
            const found = findExecProgram(exec);
            const id = app.get_id();
            if (found && !electronApps.has(id))
                electronApps.set(id, isElectronProgram(found.program));
            if (found && electronApps.get(id)) {
                const keyfile = new GLib.KeyFile();
                keyfile.load_from_file(info.get_filename(), GLib.KeyFileFlags.NONE);
                keyfile.set_string('Desktop Entry', 'Exec',
                    `${exec.slice(0, found.end)} ${ELECTRON_NO_TITLE_BAR}${exec.slice(found.end)}`);
                Gio.DesktopAppInfo.new_from_keyfile(keyfile)
                    .launch([], global.create_app_launch_context(0, -1));
                return;
            }
        }
    } catch (e) {
        console.warn(`[tvmode] could not start ${app.get_id()} without its title bar: ${e.message}`);
    }
    app.activate();
}

/**
 * A tall app tile: icon and name. Click/Enter opens the app (or brings it back), middle click opens
 * a new window, right click / Menu key / holding Enter shows GNOME's app menu.
 *
 * Given a window, the tile stands for that window instead: it shows the
 * window title (kept up to date) and Click/Enter brings that window back,
 * switching to its workspace.
 */
/**
 * Places a window's clone so the window's frame (not its shadows or other
 * buffer margins) covers the container, centered and cropped to fit.
 */
const WindowCloneLayout = GObject.registerClass(
class WindowCloneLayout extends Clutter.LayoutManager {
    constructor(win) {
        super();
        this._win = win;
    }

    vfunc_get_preferred_width() {
        return [0, 0];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }

    vfunc_allocate(container, box) {
        const frame = this._win.get_frame_rect();
        const buffer = this._win.get_buffer_rect();
        if (frame.width <= 0 || frame.height <= 0)
            return;
        const [width, height] = box.get_size();
        const scale = Math.max(width / frame.width, height / frame.height);
        const x = box.x1 + (width - frame.width * scale) / 2 + (buffer.x - frame.x) * scale;
        const y = box.y1 + (height - frame.height * scale) / 2 + (buffer.y - frame.y) * scale;

        const childBox = new Clutter.ActorBox();
        childBox.set_origin(Math.round(x), Math.round(y));
        childBox.set_size(Math.round(buffer.width * scale), Math.round(buffer.height * scale));
        for (const child of container.get_children())
            child.allocate(childBox);
    }
});

/**
 * Cuts an actor to a rounded rectangle (clip_to_allocation can only clip
 * square). Antialiased; works on premultiplied colors.
 */
const ROUNDED_DECLARATIONS = `
uniform vec2 bounds;
uniform float radius;
`;
const ROUNDED_CODE = `
vec2 p = cogl_tex_coord_in[0].xy * bounds;
vec2 q = abs(p - bounds * 0.5) - (bounds * 0.5 - radius);
float dist = length(max(q, 0.0)) - radius;
cogl_color_out *= clamp(0.5 - dist, 0.0, 1.0);
`;

const RoundedCornersEffect = GObject.registerClass(
class RoundedCornersEffect extends Shell.GLSLEffect {
    _init(params) {
        super._init(params);
        this._boundsLocation = this.get_uniform_location('bounds');
        this._radiusLocation = this.get_uniform_location('radius');
        this.setBounds(1, 1, 0);
    }

    vfunc_build_pipeline() {
        this.add_glsl_snippet(Cogl.SnippetHook.FRAGMENT,
            ROUNDED_DECLARATIONS, ROUNDED_CODE, false);
    }

    // Size of the actor and corner radius, in physical pixels.
    setBounds(width, height, radius) {
        this.set_uniform_float(this._boundsLocation, 2, [width, height]);
        this.set_uniform_float(this._radiusLocation, 1, [radius]);
        this.queue_repaint();
    }
});

/**
 * GNOME's app menu, with the favorite item named after the home screen's
 * Favorites row instead of the dash (which TV mode doesn't show).
 */
class TvAppMenu extends AppMenu {
    _updateFavoriteItem() {
        super._updateFavoriteItem();
        const id = this._app?.id;
        if (!id || !this._toggleFavoriteItem.visible)
            return;
        this._toggleFavoriteItem.label.text = this._appFavorites.isFavorite(id)
            ? _('Remove from Favorites')
            : _('Add to Favorites');
    }
}

const TvTile = GObject.registerClass(
class TvTile extends St.Button {
    constructor(app, win = null) {
        super({
            style_class: win ? 'tvmode-window-tile' : 'tvmode-tile',
            can_focus: true,
            reactive: true,
            track_hover: true,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE,
        });
        this.app = app;
        this.window = win;
        // Identifies the tile across home rebuilds (to restore focus).
        this.focusId = win ? `window:${win.get_id()}` : app.get_id();
        this._menu = null;

        this.set_child(win ? this._buildWindowCard(app, win) : this._buildAppTile(app));

        this.connect('popup-menu', () => this.popupMenu());
        // Connected before the menu exists, so these run ahead of the key
        // handler GNOME's PopupMenu adds to its source (which toggles the
        // menu on Enter).
        this.connect('key-press-event', (_a, event) => this._onKeyPress(event));
        this.connect('key-release-event', (_a, event) => this._onKeyRelease(event));
        this.connect('key-focus-out', () => this._cancelHold());
        this.connect('destroy', () => {
            this._cancelHold();
            this._menu?.destroy();
        });
    }

    // Icon and app name side by side.
    _buildAppTile(app) {
        const box = new St.BoxLayout({
            style_class: 'tvmode-tile-box',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(new St.Bin({
            child: app.create_icon_texture(TILE_ICON_SIZE),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const labelBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const label = new St.Label({
            style_class: 'tvmode-tile-label',
            text: app.get_name(),
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.x_align = Clutter.ActorAlign.START;
        label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        labelBox.add_child(label);

        box.add_child(labelBox);
        return box;
    }

    // A live preview of the window with the app icon as a badge in its
    // corner, and the window title below.
    _buildWindowCard(app, win) {
        const card = new St.BoxLayout({
            style_class: 'tvmode-window-card',
            orientation: Clutter.Orientation.VERTICAL,
        });

        const preview = new St.Widget({
            style_class: 'tvmode-window-preview',
            layout_manager: new Clutter.BinLayout(),
        });
        const actor = win.get_compositor_private();
        if (actor) {
            const holder = new St.Widget({
                layout_manager: new WindowCloneLayout(win),
                clip_to_allocation: true,
                x_expand: true,
                y_expand: true,
            });
            holder.add_child(new Clutter.Clone({source: actor}));
            win.connectObject('size-changed', () => holder.queue_relayout(), this);

            const corners = new RoundedCornersEffect();
            holder.add_effect(corners);
            holder.connect('notify::allocation', () => {
                const [width, height] = holder.get_allocation_box().get_size();
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                corners.setBounds(width, height, WINDOW_PREVIEW_RADIUS * scale);
            });
            preview.add_child(holder);
        } else {
            // No window actor to show: a big icon instead.
            preview.add_child(new St.Bin({
                child: app.create_icon_texture(TILE_ICON_SIZE),
                x_expand: true,
                y_expand: true,
            }));
        }
        card.add_child(preview);

        // Title row: app icon, then the window title.
        const titleRow = new St.BoxLayout({style_class: 'tvmode-window-title-row'});
        titleRow.add_child(new St.Bin({
            child: app.create_icon_texture(WINDOW_TITLE_ICON_SIZE),
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const label = new St.Label({
            style_class: 'tvmode-window-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const syncTitle = () => {
            label.text = win.get_title() || app.get_name();
        };
        syncTitle();
        win.connectObject('notify::title', syncTitle, this);
        titleRow.add_child(label);
        card.add_child(titleRow);

        return card;
    }

    // Enter/Space: a tap activates on release, holding opens the menu.
    _onKeyPress(event) {
        if (!ACTIVATE_KEYS.includes(event.get_key_symbol()))
            return Clutter.EVENT_PROPAGATE;
        const repeated = event.get_flags() & Clutter.EventFlags.FLAG_REPEATED;
        if (!repeated && !this._holdId) {
            this._holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MENU_HOLD_TIME, () => {
                this._holdId = 0;
                // Don't focus a menu item yet: the held key would repeat
                // into it. The menu focuses its first item on release.
                this.popupMenu(false);
                return GLib.SOURCE_REMOVE;
            });
        }
        return Clutter.EVENT_STOP;
    }

    _onKeyRelease(event) {
        if (!ACTIVATE_KEYS.includes(event.get_key_symbol()))
            return Clutter.EVENT_PROPAGATE;
        if (this._holdId) {
            this._cancelHold();
            this.vfunc_clicked(Clutter.BUTTON_PRIMARY);
        }
        return Clutter.EVENT_STOP;
    }

    _cancelHold() {
        if (this._holdId)
            GLib.source_remove(this._holdId);
        this._holdId = 0;
    }

    vfunc_clicked(button) {
        if (button === Clutter.BUTTON_SECONDARY) {
            this.popupMenu();
            return;
        }
        // Leave home for the app's black shell before the app shows up.
        this.onLaunch?.();
        if (button === Clutter.BUTTON_MIDDLE && this.app.can_open_new_window())
            this.app.open_new_window(-1);
        else if (this.window)
            Main.activateWindow(this.window);
        else
            launchApp(this.app);
    }

    popupMenu(focusItem = true) {
        if (!this._menu) {
            this._menu = new TvAppMenu(this, St.Side.TOP, {
                favoritesSection: true,
                showSingleWindows: true,
            });
            this._menu.setApp(this.app);
            this._menuManager = new PopupMenu.PopupMenuManager(this);
            this._menuManager.addMenu(this._menu);
            Main.uiGroup.add_child(this._menu.actor);
            // Opened by holding Enter: focus the first item once it's let go.
            this._menu.actor.connect('key-release-event', (_a, event) => {
                if (this._focusOnRelease && ACTIVATE_KEYS.includes(event.get_key_symbol()))
                    this._focusMenu();
                return Clutter.EVENT_PROPAGATE;
            });
        }
        this._menu.open(BoxPointer.PopupAnimation.FULL);
        if (focusItem)
            this._focusMenu();
        else
            this._focusOnRelease = true;
    }

    _focusMenu() {
        this._focusOnRelease = false;
        this._menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
    }
});

/**
 * The home screen. It lives in GNOME's background group (the wallpaper
 * layer, which Mutter always keeps below every window), so it is visible
 * exactly when no window covers it, and never hides windows itself.
 */
const BLUR_EFFECT = 'tvmode-wallpaper-blur';

class TvHome {
    constructor(settings, onLaunch) {
        this._settings = settings;
        this._onLaunch = onLaunch;
        this._appSystem = Shell.AppSystem.get_default();
        this._favorites = AppFavorites.getAppFavorites();
        this._bgGroup = Main.layoutManager._backgroundGroup;
        this._rows = [];
        this._lastFocus = null; // {row, id}: a tile's focusId
        this._rebuildId = 0;

        this.actor = new St.BoxLayout({
            style_class: 'tvmode-home',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });
        this._scrollView = new St.ScrollView({
            style_class: 'tvmode-home-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.EXTERNAL,
            x_expand: true,
            y_expand: true,
        });
        this._list = new St.BoxLayout({
            style_class: 'tvmode-rows',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scrollView.child = this._list;
        this.actor.add_child(this._scrollView);
        this._bgGroup.add_child(this.actor);

        const invalidate = () => this._invalidate();
        const relayout = () => this._relayout();
        this._signals = [
            [this._appSystem, this._appSystem.connect('installed-changed', invalidate)],
            [this._appSystem, this._appSystem.connect('app-state-changed', invalidate)],
            [this._favorites, this._favorites.connect('changed', invalidate)],
            // Open apps row: windows coming and going (closing is watched per tile).
            [global.display, global.display.connect('window-created', invalidate)],
            // ...and their most-recently-used order.
            [global.display, global.display.connect('notify::focus-window', invalidate)],
            [Main.layoutManager, Main.layoutManager.connect('monitors-changed', relayout)],
            [Main.panel, Main.panel.connect('notify::height', relayout)],
            // New wallpaper actors get added on top; stay above them.
            [this._bgGroup, this._bgGroup.connect('child-added', (_g, child) => {
                if (child !== this.actor) {
                    this._bgGroup.set_child_above_sibling(this.actor, null);
                    this._blurWallpaper(child);
                }
            })],
            [this._settings, this._settings.connect('changed::wallpaper-blur',
                () => this._syncBlur())],
        ];
        this._syncBlur();

        this._relayout();
        this._rebuild();
    }

    destroy() {
        for (const [obj, id] of this._signals)
            obj.disconnect(id);
        if (this._rebuildId)
            GLib.source_remove(this._rebuildId);
        for (const child of this._bgGroup.get_children())
            child.remove_effect_by_name(BLUR_EFFECT);
        this.actor.destroy();
    }

    // Blur every wallpaper actor (one per monitor) by the configured radius.
    _syncBlur() {
        for (const child of this._bgGroup.get_children()) {
            if (child !== this.actor)
                this._blurWallpaper(child);
        }
    }

    _blurWallpaper(actor) {
        const radius = this._settings.get_int('wallpaper-blur');
        let effect = actor.get_effect(BLUR_EFFECT);
        if (radius <= 0) {
            if (effect)
                actor.remove_effect(effect);
            return;
        }
        if (!effect) {
            effect = new Shell.BlurEffect({mode: Shell.BlurMode.ACTOR});
            actor.add_effect_with_name(BLUR_EFFECT, effect);
        }
        effect.radius = radius;
    }

    // Cover the primary monitor, leaving room for the top bar (row 1).
    _relayout() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        this.actor.set_position(monitor.x, monitor.y);
        this.actor.set_size(monitor.width, monitor.height);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this.actor.style = `padding-top: ${Math.round(Main.panel.height / scale)}px;`;
    }

    // True while the keyboard is on home (tiles or top bar row).
    hasFocus() {
        const focus = global.stage.key_focus;
        if (!focus)
            return false;
        return this.actor.contains(focus) || this._panelItems().some(i => i.contains(focus));
    }

    _invalidate() {
        if (this._rebuildId)
            return;
        this._rebuildId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._rebuildId = 0;
            const focus = global.stage.key_focus;
            const hadFocus = focus && this.actor.contains(focus);
            this._rebuild();
            if (hadFocus)
                this.focusDefault();
            return GLib.SOURCE_REMOVE;
        });
    }

    // ---- Building rows ----

    _rebuild() {
        this._list.destroy_all_children();
        this._rows = [];

        const installed = this._appSystem.get_installed()
            .filter(info => info.should_show())
            .map(info => this._appSystem.lookup_app(info.get_id()))
            .filter(app => app)
            .sort((a, b) => a.get_name().localeCompare(b.get_name()));

        // Every open window, from all workspaces, most recently used first.
        const tracker = Shell.WindowTracker.get_default();
        const windows = global.display.get_tab_list(Meta.TabList.NORMAL, null)
            .filter(isAppWindow)
            .map(win => ({app: tracker.get_window_app(win), win}))
            .filter(({app}) => app);
        this._addRow('windows', _('Open Apps'), windows);

        // Running apps are already in the open apps row.
        this._addRow('dash', _('Favorites'), this._favorites.getFavorites());

        const grouped = CATEGORY_ROWS.map(() => []);
        const other = [];
        for (const app of installed) {
            const cats = (app.get_app_info().get_categories() ?? '').split(';');
            const i = CATEGORY_ROWS.findIndex(row => row.categories.some(c => cats.includes(c)));
            (i >= 0 ? grouped[i] : other).push(app);
        }
        CATEGORY_ROWS.forEach((row, i) => this._addRow(row.title, _(row.title), grouped[i]));
        this._addRow('other', _('Other'), other);
    }

    // `entries` are apps, or {app, win} for window tiles.
    _addRow(key, title, entries) {
        if (entries.length === 0)
            return;

        const section = new St.BoxLayout({
            style_class: 'tvmode-section',
            orientation: Clutter.Orientation.VERTICAL,
        });
        section.add_child(new St.Label({style_class: 'tvmode-section-title', text: title}));

        const scrollView = new St.ScrollView({
            style_class: 'tvmode-row-scroll',
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            enable_mouse_scrolling: false,
            x_expand: true,
            clip_to_allocation: true,
        });
        // Horizontal wheel/touchpad scrolls the row; vertical goes to the page.
        scrollView.connect('scroll-event', (_a, event) => this._onRowScroll(scrollView, event));
        // Draw tiles into the row's side padding (clipping happens at the
        // scroll view's edge instead), so the edge fade lands on the tiles.
        const box = new St.BoxLayout({style_class: 'tvmode-row', clip_to_view: false});
        scrollView.child = box;
        section.add_child(scrollView);

        const row = {key, section, scrollView, items: []};
        for (const entry of entries) {
            const tile = entry.win ? new TvTile(entry.app, entry.win) : new TvTile(entry);
            tile.onLaunch = this._onLaunch;
            if (entry.win)
                entry.win.connectObject('unmanaged', () => this._invalidate(), tile);
            tile.connect('key-focus-in', () => {
                this._lastFocus = {row: key, id: tile.focusId};
                this._scrollToTile(row, tile);
            });
            box.add_child(tile);
            row.items.push(tile);
        }

        this._rows.push(row);
        this._list.add_child(section);
    }

    // Keep the focused tile in view with part of its neighbor showing, and
    // snap the focused row to the top of the page (like a TV launcher).
    _scrollToTile(row, tile) {
        const {x1, x2} = tile.get_allocation_box();
        scrollIntoView(row.scrollView.hadjustment, x1, x2, (x2 - x1) * 0.75);

        const vadjustment = this._scrollView.vadjustment;
        const top = this._rows[0] === row ? 0 : row.section.get_allocation_box().y1 - ROW_SNAP_OFFSET;
        scrollIntoView(vadjustment, top, top + vadjustment.page_size, 0);
    }

    _onRowScroll(scrollView, event) {
        const direction = event.get_scroll_direction();
        let dx = 0;
        if (direction === Clutter.ScrollDirection.SMOOTH) {
            const [sx, sy] = event.get_scroll_delta();
            if (Math.abs(sx) <= Math.abs(sy))
                return Clutter.EVENT_PROPAGATE;
            dx = sx * 40;
        } else if (direction === Clutter.ScrollDirection.LEFT) {
            dx = -80;
        } else if (direction === Clutter.ScrollDirection.RIGHT) {
            dx = 80;
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        const adjustment = scrollView.hadjustment;
        adjustment.remove_transition('value');
        adjustment.value = Math.clamp(adjustment.value + dx, adjustment.lower,
            Math.max(adjustment.lower, adjustment.upper - adjustment.page_size));
        return Clutter.EVENT_STOP;
    }

    // ---- Keyboard navigation ----

    // The top bar's right side (status icons + clock) is the first row.
    _panelItems() {
        return Main.panel._rightBox.get_children()
            .filter(container => container.visible)
            .map(container => container.child)
            .filter(button => button?.visible && button.reactive && button.can_focus);
    }

    _navRows() {
        return [this._panelItems(), ...this._rows.map(r => r.items)];
    }

    // Focus the window's tile in the open apps row. Remembered, so it still
    // wins if the row is rebuilt right after (e.g. the window is new).
    focusWindow(win) {
        this._lastFocus = {row: 'windows', id: `window:${win.get_id()}`};
        this.focusDefault();
    }

    focusDefault() {
        const last = this._lastFocus;
        const row = this._rows.find(r => r.key === last?.row) ?? this._rows[0];
        const item = row?.items.find(i => i.focusId === last?.id) ?? row?.items[0];
        (item ?? this._panelItems()[0])?.grab_key_focus();
    }

    // Returns true if the key was handled.
    handleKey(symbol) {
        const focus = global.stage.key_focus;

        if (ACTIVATE_KEYS.includes(symbol) && focus?.menu && this._panelItems().includes(focus)) {
            focus.menu.toggle();
            if (focus.menu.isOpen)
                focus.menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
            return true;
        }

        const arrow = ARROWS[symbol];
        if (!arrow)
            return false;

        const rows = this._navRows();
        const r = rows.findIndex(items => items.some(i => i.contains(focus)));
        if (r < 0) {
            this.focusDefault();
            return true;
        }
        const i = rows[r].findIndex(it => it.contains(focus));
        const [dx, dy] = arrow;

        if (dx !== 0) {
            rows[r][Math.clamp(i + dx, 0, rows[r].length - 1)].grab_key_focus();
            return true;
        }

        let target = r + dy;
        while (target >= 0 && target < rows.length && rows[target].length === 0)
            target += dy;
        if (target < 0 || target >= rows.length)
            return true;

        // Pick the item in the next row that is closest horizontally.
        const x = centerX(rows[r][i]);
        const next = rows[target].reduce((best, it) =>
            Math.abs(centerX(it) - x) < Math.abs(centerX(best) - x) ? it : best);
        next.grab_key_focus();
        if (target === 0) {
            this._scrollView.vadjustment.ease(0,
                {mode: Clutter.AnimationMode.EASE_OUT_QUAD, duration: SCROLL_TIME});
        }
        return true;
    }
}

/**
 * Bigger top bar with the clock at the right end and no Activities
 * (workspace indicator) button. It keeps no band of the screen free for
 * itself (no strut), so maximized apps always get the whole screen, even
 * the ones that open maximized on their own. While an app is on screen the
 * top bar is hidden (setHidden). Undone by restore().
 */
class PanelTweaks {
    apply() {
        Main.panel.add_style_class_name('tvmode-panel');
        this._trackPanelBox(false);
        this._sync();
        // The panel puts the clock back and re-shows its buttons on session
        // mode changes (e.g. lock screen).
        this._sessionId = Main.sessionMode.connect('updated', () => this._sync());
    }

    _sync() {
        Main.panel.statusArea.activities?.container.hide();
        this._moveClock();
    }

    _moveClock() {
        if (Main.sessionMode.isLocked)
            return;
        const clock = Main.panel.statusArea.dateMenu?.container;
        if (!clock || clock.get_parent() === Main.panel._rightBox)
            return;
        this._clockParent ??= clock.get_parent();
        this._clockIndex ??= this._clockParent.get_children().indexOf(clock);
        clock.get_parent()?.remove_child(clock);
        Main.panel._rightBox.add_child(clock);
    }

    // Re-track the top bar's box as chrome with or without a strut; with
    // one it's how GNOME's layout manager tracks it.
    _trackPanelBox(affectsStruts) {
        const box = Main.layoutManager.panelBox;
        Main.layoutManager.untrackChrome(box);
        Main.layoutManager.trackChrome(box, {affectsStruts, trackFullscreen: true});
    }

    setHidden(hidden) {
        Main.layoutManager.panelBox.visible = !hidden;
    }

    restore() {
        this.setHidden(false);
        this._trackPanelBox(true);
        Main.sessionMode.disconnect(this._sessionId);
        Main.panel.remove_style_class_name('tvmode-panel');
        Main.panel.statusArea.activities?.container.show();
        const clock = Main.panel.statusArea.dateMenu?.container;
        if (clock && this._clockParent && clock.get_parent() === Main.panel._rightBox) {
            Main.panel._rightBox.remove_child(clock);
            this._clockParent.insert_child_at_index(clock, this._clockIndex);
        }
    }
}

/**
 * No overview while TV mode is on. Every way in (Super key, hot corner,
 * Activities button, toggle-overview keybinding, app search) goes through
 * Main.overview.show/toggle/showApps, so those become no-ops; the touchpad
 * gesture is turned off. Undone by restore().
 */
const BLOCKED_OVERVIEW_METHODS = ['show', 'showApps', 'toggle', 'selectApp'];

class OverviewBlocker {
    apply() {
        const overview = Main.overview;
        if (overview.visible)
            overview.hide();
        // Shadow the prototype methods on the instance; restore() deletes them.
        for (const name of BLOCKED_OVERVIEW_METHODS)
            overview[name] = () => {};

        const tracker = overview._swipeTracker;
        if (tracker) {
            this._swipeWasEnabled = tracker.enabled;
            tracker.enabled = false;
        }
    }

    restore() {
        const overview = Main.overview;
        for (const name of BLOCKED_OVERVIEW_METHODS)
            delete overview[name];
        if (overview._swipeTracker && this._swipeWasEnabled !== undefined)
            overview._swipeTracker.enabled = this._swipeWasEnabled;
    }
}

/**
 * No window animations while TV mode is on. GNOME's window manager asks
 * _shouldAnimateActor() before animating a window being opened (map),
 * closed (destroy), minimized, unminimized or resized (maximize,
 * fullscreen); answering false makes every one of them instant.
 * Undone by restore().
 */
class WindowAnimationBlocker {
    apply() {
        // Shadow the prototype method on the instance; restore() deletes it.
        Main.wm._shouldAnimateActor = () => false;
    }

    restore() {
        delete Main.wm._shouldAnimateActor;
    }
}

/**
 * No minimize/maximize/close buttons in app title bars while TV mode is on.
 * GTK3, GTK4 and libadwaita headerbars (client-side decorations) follow
 * GNOME's button-layout setting live, so it is set to ':' (no buttons on
 * either side). Title bars Mutter draws itself (X11 apps) are removed
 * altogether by WindowShells.
 *
 * The original layout is saved in the extension's settings rather than in
 * memory, so it is put back even if the shell crashed while TV mode was on.
 * Undone by restore().
 */
const WM_PREFS_SCHEMA = 'org.gnome.desktop.wm.preferences';
const NO_BUTTONS_LAYOUT = ':';

class WindowButtonsHider {
    constructor(settings) {
        this._settings = settings;
        this._wmPrefs = new Gio.Settings({schema_id: WM_PREFS_SCHEMA});
    }

    apply() {
        // Already saved means the last session never restored it (crash):
        // keep that one, the current value is our own ':'.
        if (this._settings.get_strv('saved-button-layout').length === 0) {
            this._settings.set_strv('saved-button-layout',
                [this._wmPrefs.get_string('button-layout')]);
        }
        this._wmPrefs.set_string('button-layout', NO_BUTTONS_LAYOUT);
    }

    restore() {
        const [saved] = this._settings.get_strv('saved-button-layout');
        if (saved !== undefined)
            this._wmPrefs.set_string('button-layout', saved);
        else
            this._wmPrefs.reset('button-layout');
        this._settings.set_strv('saved-button-layout', []);
    }
}

/**
 * Intro: a black screen with the TV logo and a configurable text. It shows
 * at once (no fade-in), stays until GNOME has finished starting up (and at
 * least INTRO_MIN_TIME), then fades away. Once started, any key or click
 * skips it.
 *
 * At login it goes straight on the stage, above the UI group: it is there
 * the moment the stage first shows, and GNOME's startup animation (which
 * scales and fades the UI group) doesn't touch it. No modal grab during
 * startup: GNOME resets its action mode when startup completes, and a grab
 * held across that would leave the shell's keybindings off afterwards.
 */
const INTRO_MIN_TIME = 1000;
const INTRO_FADE_TIME = 500;
const INTRO_SKIP_FADE_TIME = 200;

class TvIntro {
    constructor(text, onDone) {
        this._onDone = onDone;
        this._done = false;
        this._signals = [];

        // Black over every monitor, above windows and the top bar.
        this._actor = new St.Widget({
            style_class: 'tvmode-intro',
            reactive: true,
            can_focus: true,
        });
        this._actor.add_constraint(new Clutter.BindConstraint({
            source: global.stage,
            coordinate: Clutter.BindCoordinate.ALL,
        }));

        // Everything else is centered on the primary monitor.
        this._screen = new St.Widget({layout_manager: new Clutter.BinLayout()});
        this._actor.add_child(this._screen);

        const content = new St.BoxLayout({
            style_class: 'tvmode-intro-content',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        content.add_child(new St.Icon({
            style_class: 'tvmode-intro-logo',
            icon_name: 'video-display-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
        }));
        if (text) {
            const label = new St.Label({
                style_class: 'tvmode-intro-text',
                text,
                x_align: Clutter.ActorAlign.CENTER,
            });
            // Never cut the text off: wrap long text instead.
            label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            label.clutter_text.line_wrap = true;
            label.clutter_text.line_alignment = Pango.Alignment.CENTER;
            content.add_child(label);
        }
        this._screen.add_child(content);
        this._layout();
        this._connect(Main.layoutManager, 'monitors-changed', () => this._layout());

        this._actor.connect('key-press-event', () => this._skip());
        this._actor.connect('button-press-event', () => this._skip());
        this._actor.connect('touch-event', () => this._skip());
    }

    _connect(obj, signal, handler) {
        this._signals.push([obj, obj.connect(signal, handler)]);
    }

    // Monitors may not be known yet this early in startup: then fill the stage.
    _layout() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (monitor) {
            this._screen.set_position(monitor.x, monitor.y);
            this._screen.set_size(monitor.width, monitor.height);
        } else {
            this._screen.set_position(0, 0);
            this._screen.set_size(global.stage.width, global.stage.height);
        }
    }

    play() {
        this._shownAt = GLib.get_monotonic_time();
        this._startingUp = Main.layoutManager._startingUp;
        if (this._startingUp) {
            this._onStage = true;
            global.stage.add_child(this._actor);
            // Stay on top of anything GNOME adds to the stage meanwhile.
            const raise = () => global.stage.set_child_above_sibling(this._actor, null);
            this._connect(Main.layoutManager, 'startup-prepared', raise);
            this._connect(Main.layoutManager, 'startup-complete', () => {
                this._startingUp = false;
                raise();
                this._scheduleFadeOut();
            });
        } else {
            Main.layoutManager.addTopChrome(this._actor);
            // Hold the input while the intro runs, so keys don't reach apps.
            try {
                this._grab = Main.pushModal(this._actor, {actionMode: Shell.ActionMode.NONE});
            } catch (e) {
                this._grab = null;
            }
            this._scheduleFadeOut();
        }
        this._actor.grab_key_focus();
    }

    // Fade out once it has been up for INTRO_MIN_TIME.
    _scheduleFadeOut() {
        const elapsed = (GLib.get_monotonic_time() - this._shownAt) / 1000;
        const wait = Math.max(0, Math.round(INTRO_MIN_TIME - elapsed));
        this._holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, wait, () => {
            this._holdId = 0;
            this._fadeOut(INTRO_FADE_TIME);
            return GLib.SOURCE_REMOVE;
        });
    }

    _skip() {
        // Skipping during startup would just show GNOME still loading.
        if (!this._startingUp)
            this._fadeOut(INTRO_SKIP_FADE_TIME);
        return Clutter.EVENT_STOP;
    }

    _fadeOut(duration) {
        if (this._fading || this._done)
            return;
        this._fading = true;
        this._clearHold();
        this._releaseInput();
        this._actor.ease({
            opacity: 0,
            duration,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => this.destroy(),
        });
    }

    _clearHold() {
        if (this._holdId) {
            GLib.source_remove(this._holdId);
            this._holdId = 0;
        }
    }

    _releaseInput() {
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
    }

    destroy() {
        if (this._done)
            return;
        this._done = true;
        for (const [obj, id] of this._signals)
            obj.disconnect(id);
        this._signals = [];
        this._clearHold();
        this._releaseInput();
        if (!this._onStage)
            Main.layoutManager.removeChrome(this._actor);
        this._actor.destroy();
        this._onDone?.();
    }
}

/**
 * Every app window gets its own "shell": a black backdrop over its whole
 * monitor, stacked right below the window, so the app is all you see.
 * Launching an app from home shows a black shell right away (startLaunch),
 * and new windows stay invisible until they are at their final size, so
 * the app appears already maximized instead of jumping into place.
 * The window itself is made as big as it can be: maximized when it can be,
 * otherwise grown up to its maximum size and centered on the backdrop (a
 * 200x200 window stays 200x200, in the middle of a black screen).
 *
 * This is "forced": a window that gets unmaximized or moved is put back.
 * Windows that make themselves fullscreen (games, videos) are left alone.
 * Undone by destroy(): backdrops go and maximized windows are restored.
 */
// _MOTIF_WM_HINTS values: flags=decorations, then functions, decorations,
// input mode, status. Mutter reads it live and drops (or puts back) the
// title bar it draws for X11 windows.
const MOTIF_NO_DECORATIONS = '0x2, 0x0, 0x0, 0x0, 0x0';
const MOTIF_ALL_DECORATIONS = '0x2, 0x0, 0x1, 0x0, 0x0';

const LAUNCH_TIMEOUT = 20; // seconds of black screen for an app that never shows up
const REVEAL_TIMEOUT = 1500; // ms: show a new window anyway if it never settles

class WindowShells {
    constructor(onChange) {
        this._onChange = onChange; // launch ended, or a window got revealed
        this._launch = null; // black shell shown while an app starts
        this._launchTimeoutId = 0;
        this._pending = new Map(); // new MetaWindow -> reveal timeout id
        this._shells = new Map(); // MetaWindow -> {backdrop, fitId}
        this._maximized = new Set(); // windows we maximized
        this._undecorated = new Set(); // X11 windows we took the title bar from
        this._grabbed = null; // window being moved/resized by the user
        this._signals = [];
        const connect = (obj, signal, handler) =>
            this._signals.push([obj, obj.connect(signal, handler)]);

        // Mutter restacks window actors on its own; keep each backdrop
        // right below its window.
        connect(global.display, 'restacked', () => this._restack());
        connect(global.display, 'grab-op-begin', (_d, win) => {
            this._grabbed = win;
        });
        connect(global.display, 'grab-op-end', (_d, win) => {
            this._grabbed = null;
            this._queueFit(win);
        });
        // Also when the top bar hides or shows (its strut comes and goes).
        connect(global.display, 'workareas-changed', () => {
            for (const win of this._shells.keys())
                this._queueFit(win);
        });
        connect(Main.layoutManager, 'monitors-changed', () => {
            for (const win of this._shells.keys()) {
                this._syncBackdrop(win);
                this._queueFit(win);
            }
        });
    }

    get launching() {
        return this._launch !== null;
    }

    // Black over the primary monitor (where home is), right above the
    // wallpaper and home and below every window, until the app shows up.
    startLaunch() {
        if (!this._launch) {
            this._launch = new St.Widget({style_class: 'tvmode-window-shell', reactive: true});
            global.window_group.insert_child_above(this._launch, Main.layoutManager._backgroundGroup);
            const monitor = Main.layoutManager.primaryMonitor;
            this._launch.set_position(monitor.x, monitor.y);
            this._launch.set_size(monitor.width, monitor.height);
        }
        if (this._launchTimeoutId)
            GLib.source_remove(this._launchTimeoutId);
        this._launchTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, LAUNCH_TIMEOUT, () => {
            this._launchTimeoutId = 0;
            this.endLaunch();
            this._onChange();
            return GLib.SOURCE_REMOVE;
        });
    }

    endLaunch() {
        if (this._launchTimeoutId)
            GLib.source_remove(this._launchTimeoutId);
        this._launchTimeoutId = 0;
        this._launch?.destroy();
        this._launch = null;
    }

    // Title bars Mutter draws itself (X11 apps that don't draw their own,
    // e.g. through XWayland) have no API to turn off, so the window's Motif
    // hints are set to "no decorations" with xprop, like the app itself
    // could. Wayland apps always draw their own title bars, which follow the
    // no-buttons layout instead (WindowButtonsHider).
    _undecorate(win) {
        if (!isAppWindow(win) || !win.decorated || this._undecorated.has(win) ||
            win.get_client_type() !== Meta.WindowClientType.X11)
            return;
        if (this._setMotifHints(win, MOTIF_NO_DECORATIONS)) {
            this._undecorated.add(win);
            win.connectObject('unmanaged', () => this._undecorated.delete(win), this._undecorated);
        }
    }

    _setMotifHints(win, hints) {
        const xid = win.get_description()?.match(/0x[0-9a-f]+/i)?.[0];
        if (!xid)
            return false;
        try {
            Gio.Subprocess.new(
                ['xprop', '-id', xid, '-f', '_MOTIF_WM_HINTS', '32c', '-set', '_MOTIF_WM_HINTS', hints],
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            return true;
        } catch (e) {
            console.warn(`[tvmode] could not remove title bar (is xprop installed?): ${e.message}`);
            return false;
        }
    }

    // A new app window: no Mutter title bar, and invisible until fitted.
    hideUntilFitted(win) {
        this._undecorate(win);
        const actor = win.get_compositor_private();
        if (!actor || !isAppWindow(win) || this._pending.has(win))
            return;
        actor.opacity = 0;
        this._pending.set(win, GLib.timeout_add(GLib.PRIORITY_DEFAULT, REVEAL_TIMEOUT, () => {
            this._pending.set(win, 0);
            this._reveal(win);
            return GLib.SOURCE_REMOVE;
        }));
        win.connectObject('unmanaged', () => this._reveal(win), this._pending);
    }

    isPending(win) {
        return this._pending.has(win);
    }

    _reveal(win) {
        if (!this._pending.has(win))
            return;
        const id = this._pending.get(win);
        if (id)
            GLib.source_remove(id);
        this._pending.delete(win);
        win.disconnectObject(this._pending);
        const actor = win.get_compositor_private();
        if (actor)
            actor.opacity = 255;
        this._onChange();
    }

    // Give a (shown) app window its shell and its size. Safe to call again.
    track(win) {
        const actor = win.get_compositor_private();
        if (!actor || !isAppWindow(win))
            return;
        this._undecorate(win);
        if (!this._shells.has(win))
            this._addShell(win, actor);
        this._fitAndReveal(win);
    }

    _fitAndReveal(win) {
        if (this._fit(win))
            this._reveal(win);
    }

    _addShell(win, actor) {
        const backdrop = new St.Widget({
            style_class: 'tvmode-window-shell',
            reactive: true, // clicks around a small window don't reach home
        });
        backdrop.connect('button-press-event', () => {
            Main.activateWindow(win);
            return Clutter.EVENT_STOP;
        });
        // Hidden along with the window (minimized, other workspace).
        actor.bind_property('visible', backdrop, 'visible', GObject.BindingFlags.SYNC_CREATE);
        global.window_group.insert_child_below(backdrop, actor);

        const shell = {backdrop, fitId: 0};
        this._shells.set(win, shell);
        win.connectObject(
            'size-changed', () => this._queueFit(win),
            'position-changed', () => this._queueFit(win),
            'notify::monitor', () => this._syncBackdrop(win),
            'unmanaged', () => this._removeShell(win),
            this);
        this._syncBackdrop(win);
    }

    _removeShell(win) {
        const shell = this._shells.get(win);
        if (!shell)
            return;
        if (shell.fitId)
            GLib.source_remove(shell.fitId);
        win.disconnectObject(this);
        shell.backdrop.destroy();
        this._shells.delete(win);
        this._maximized.delete(win);
    }

    _syncBackdrop(win) {
        const shell = this._shells.get(win);
        const monitor = win.get_monitor();
        if (!shell || monitor < 0)
            return;
        const geometry = global.display.get_monitor_geometry(monitor);
        shell.backdrop.set_position(geometry.x, geometry.y);
        shell.backdrop.set_size(geometry.width, geometry.height);
    }

    _restack() {
        if (this._launch)
            global.window_group.set_child_above_sibling(this._launch, Main.layoutManager._backgroundGroup);
        for (const [win, {backdrop}] of this._shells) {
            const actor = win.get_compositor_private();
            if (actor && actor.get_parent() === backdrop.get_parent())
                global.window_group.set_child_below_sibling(backdrop, actor);
        }
    }

    // Fitting from inside a size/position signal would re-enter Mutter's
    // move/resize code: do it once things settle.
    _queueFit(win) {
        const shell = this._shells.get(win);
        if (!shell || shell.fitId)
            return;
        shell.fitId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            shell.fitId = 0;
            this._fitAndReveal(win);
            return GLib.SOURCE_REMOVE;
        });
    }

    // Returns true once the window is at its final size and place.
    _fit(win) {
        if (!this._shells.has(win) || win.minimized || win === this._grabbed)
            return false;
        if (win.is_fullscreen())
            return true;

        const area = win.get_work_area_current_monitor();
        let frame = win.get_frame_rect();

        if (win.can_maximize()) {
            if (win.get_maximized() !== Meta.MaximizeFlags.BOTH) {
                win.maximize(Meta.MaximizeFlags.BOTH);
                this._maximized.add(win);
                return false; // settles on the size-changed that follows
            }
            return frame.width === area.width && frame.height === area.height;
        }

        // Can't be maximized: as big as it allows, centered on the work area.
        if (win.resizeable && (frame.width < area.width || frame.height < area.height)) {
            // Mutter keeps it within the app's max size; the size-changed
            // that follows centers it.
            const width = Math.max(frame.width, area.width);
            const height = Math.max(frame.height, area.height);
            if (!this._shells.get(win).grown) {
                this._shells.get(win).grown = true;
                win.move_resize_frame(true, area.x, area.y, width, height);
                return false; // settles on the size-changed that follows
            }
        }
        const x = area.x + Math.max(0, Math.round((area.width - frame.width) / 2));
        const y = area.y + Math.max(0, Math.round((area.height - frame.height) / 2));
        if (frame.x === x && frame.y === y)
            return true;
        win.move_frame(true, x, y);
        return false;
    }

    destroy() {
        for (const [obj, id] of this._signals)
            obj.disconnect(id);
        this._signals = [];
        this._onChange = () => {};
        this.endLaunch();
        for (const win of [...this._pending.keys()])
            this._reveal(win);
        for (const win of this._undecorated) {
            win.disconnectObject(this._undecorated);
            this._setMotifHints(win, MOTIF_ALL_DECORATIONS);
        }
        this._undecorated.clear();
        for (const win of [...this._shells.keys()]) {
            if (this._maximized.has(win) && win.get_maximized())
                win.unmaximize(Meta.MaximizeFlags.BOTH);
            this._removeShell(win);
        }
    }
}

class TvMode {
    constructor(settings, onExitRequest) {
        this._settings = settings;
        this._onExitRequest = onExitRequest;
        this._panel = new PanelTweaks();
        this._overview = new OverviewBlocker();
        this._animations = new WindowAnimationBlocker();
        this._windowButtons = new WindowButtonsHider(settings);
        this._actions = new Map(); // accelerator action -> handler
        this._signals = [];
        this._syncId = 0;
        this._running = false;
    }

    start(showIntro = true) {
        this._running = true;
        this._panel.apply();
        this._overview.apply();
        this._animations.apply();
        this._windowButtons.apply();
        this._shells = new WindowShells(() => this._queueSync());
        this._home = new TvHome(this._settings, () => {
            this._shells.startLaunch();
            this._queueSync();
        });

        // Windows that were already open, then every new one.
        for (const actor of global.get_window_actors())
            this._shells.track(actor.meta_window);
        this._connect(global.display, 'window-created', (_d, win) => this._watchWindow(win));

        // Also on focus (catches anything missed above).
        this._connect(global.display, 'notify::focus-window', () => {
            const win = global.display.focus_window;
            if (win)
                this._trackWhenShown(win);
            this._queueSync();
        });

        // Windows coming and going: hide or show the top bar, and when the
        // last window goes away, put the keyboard on home.
        this._connect(global.window_manager, 'map', () => this._queueSync());
        this._connect(global.window_manager, 'unminimize', () => this._queueSync());
        this._connect(global.window_manager, 'minimize', () => this._queueSync());
        this._connect(Main.sessionMode, 'updated', () => this._queueSync());
        this._connect(global.window_manager, 'destroy', () => this._queueSync());
        this._connect(global.workspace_manager, 'active-workspace-changed', () => this._queueSync());

        this._connect(global.stage, 'captured-event', (_s, event) => this._onCapturedEvent(event));

        // Back works by sending Escape, which closes shell menus and popups,
        // leaves home, and means "back" to most apps.
        this._keyboard = Clutter.get_default_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._connect(global.display, 'accelerator-activated', (_d, action) =>
            this._actions.get(action)?.());
        this._grabShortcuts();
        this._connect(this._settings, 'changed', (_s, key) => {
            if (key.startsWith('shortcut-'))
                this._grabShortcuts();
        });

        this._queueSync();

        if (showIntro && !Main.sessionMode.isLocked) {
            this._intro = new TvIntro(this._settings.get_string('intro-text'), () => {
                this._intro = null;
                // The modal grab moved the keyboard focus around: put it back on home.
                if (this._running)
                    this._queueSync();
            });
            this._intro.play();
        }
    }

    // An intro shown from outside (the login one) went away: the keyboard
    // focus may have moved, so put it back on home.
    introDone() {
        if (this._running)
            this._queueSync();
    }

    stop() {
        this._running = false;
        this._intro?.destroy();
        this._intro = null;
        if (this._syncId) {
            GLib.source_remove(this._syncId);
            this._syncId = 0;
        }
        for (const [obj, id] of this._signals)
            obj.disconnect(id);
        this._signals = [];

        this._ungrabShortcuts();
        this._keyboard = null;

        this._home.destroy();
        this._panel.restore();
        this._overview.restore();
        this._animations.restore();
        this._windowButtons.restore();
        this._shells.destroy();
        this._shells = null;
    }

    _connect(obj, signal, handler) {
        this._signals.push([obj, obj.connect(signal, handler)]);
    }

    // ---- Windows ----

    _track(win) {
        if (this._running && win)
            this._shells.track(win);
    }

    // New windows: give them their shell and size once GNOME's open
    // animation is over. Too early breaks things: during window-created
    // Mutter crashes, and during the open animation the app gets stuck mid
    // resize, so the window stays invisible.
    _watchWindow(win) {
        const actor = win.get_compositor_private();
        if (!actor)
            return; // The focus handler catches it later.
        this._shells.hideUntilFitted(win);
        this._queueSync();
        const id = actor.connect('first-frame', () => {
            actor.disconnect(id);
            this._trackWhenShown(win);
        });
    }

    _trackWhenShown(win) {
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            const actor = win.get_compositor_private();
            if (!this._running || !actor)
                return GLib.SOURCE_REMOVE;
            const animating = ['opacity', 'scale-x', 'scale-y', 'translation-y']
                .some(name => actor.get_transition(name));
            if (animating) {
                const id = actor.connect('transitions-completed', () => {
                    actor.disconnect(id);
                    this._track(win);
                });
            } else {
                this._track(win);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // App windows the user can currently see on this workspace.
    _visibleWindows() {
        const ws = global.workspace_manager.get_active_workspace();
        return ws.list_windows().filter(w => isAppWindow(w) && !w.minimized);
    }

    _queueSync() {
        if (this._syncId)
            return;
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._syncId = 0;
            // The lock screen needs the top bar.
            if (Main.sessionMode.isLocked) {
                this._panel.setHidden(false);
                return GLib.SOURCE_REMOVE;
            }
            const windows = this._visibleWindows();
            // The launch shell gives way once a window is shown at its size.
            if (windows.some(w => !this._shells.isPending(w)))
                this._shells.endLaunch();
            const appShown = windows.length > 0 || this._shells.launching;
            this._panel.setHidden(appShown);
            if (!appShown && !this._home.hasFocus())
                this._home.focusDefault();
            return GLib.SOURCE_REMOVE;
        });
    }

    // ---- Home ----

    // Minimize the visible windows and put the keyboard on the tile of the
    // one that was in front.
    _goHome() {
        this._shells.endLaunch();
        const front = global.display.focus_window;
        for (const win of this._visibleWindows())
            win.minimize();
        if (front && isAppWindow(front))
            this._home.focusWindow(front);
        else
            this._home.focusDefault();
    }

    // Back from home: bring back the most recently used window, if any.
    _resume() {
        const ws = global.workspace_manager.get_active_workspace();
        const win = global.display.get_tab_list(Meta.TabList.NORMAL, ws).find(isAppWindow);
        if (win)
            Main.activateWindow(win);
    }

    _onCapturedEvent(event) {
        if (event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;
        // Menus and the lock screen hold a grab: leave them alone.
        if (global.stage.get_grab_actor() !== null || !this._home.hasFocus())
            return Clutter.EVENT_PROPAGATE;

        const symbol = event.get_key_symbol();
        // An app is starting (black shell, home hidden): Back cancels it,
        // other keys must not move the focus around the hidden home.
        if (this._shells.launching) {
            if (BACK_KEYS.includes(symbol)) {
                this._shells.endLaunch();
                this._queueSync();
            }
            return Clutter.EVENT_STOP;
        }
        if (BACK_KEYS.includes(symbol)) {
            this._resume();
            return Clutter.EVENT_STOP;
        }
        return this._home.handleKey(symbol) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    // ---- Shortcuts ----

    _grabShortcuts() {
        this._ungrabShortcuts();
        const shortcuts = {
            'shortcut-back': () => this._back(),
            'shortcut-close': () => this._closeCurrentWindow(),
            'shortcut-home': () => this._goHome(),
            'shortcut-exit': () => this._onExitRequest(),
        };
        for (const [key, handler] of Object.entries(shortcuts)) {
            for (const accelerator of this._settings.get_strv(key))
                this._grab(accelerator, handler);
        }
    }

    _grab(accelerator, handler) {
        if (!accelerator)
            return;
        const action = global.display.grab_accelerator(accelerator, Meta.KeyBindingFlags.NONE);
        if (action === Meta.KeyBindingAction.NONE) {
            console.warn(`[tvmode] could not grab ${accelerator}`);
            return;
        }
        Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), KEY_MODES);
        this._actions.set(action, handler);
    }

    _ungrabShortcuts() {
        for (const action of this._actions.keys()) {
            global.display.ungrab_accelerator(action);
            Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action),
                Shell.ActionMode.NONE);
        }
        this._actions.clear();
    }

    _back() {
        const time = GLib.get_monotonic_time();
        this._keyboard.notify_keyval(time, Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        this._keyboard.notify_keyval(time, Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
    }

    _closeCurrentWindow() {
        const win = global.display.focus_window;
        if (win && isAppWindow(win))
            win.delete(global.get_current_time());
    }
}

// Shortcuts listed in the quick settings menu, in the same order as prefs.
const MENU_SHORTCUTS = [
    ['shortcut-back', 'Back'],
    ['shortcut-close', 'Close app'],
    ['shortcut-home', 'Home'],
    ['shortcut-exit', 'Exit TV mode'],
];

/** '<Shift><Control>Delete' -> 'Shift+Ctrl+Delete' */
function formatAccelerator(accel) {
    if (!accel)
        return _('Disabled');
    const names = {Control: 'Ctrl', Primary: 'Ctrl', Super: 'Super', Alt: 'Alt', Shift: 'Shift'};
    const parts = [];
    const key = accel.replace(/<(\w+)>/g, (_m, mod) => {
        parts.push(names[mod] ?? mod);
        return '';
    });
    parts.push(key.length === 1 ? key.toUpperCase() : key);
    return parts.join('+');
}

const TvModeToggle = GObject.registerClass(
class TvModeToggle extends QuickMenuToggle {
    constructor(extension) {
        super({
            title: _('TV Mode'),
            iconName: 'video-display-symbolic',
            toggleMode: true,
        });

        this._settings = extension.getSettings();
        this.menu.setHeader('video-display-symbolic', _('TV Mode'),
            _('Remote shortcuts'));

        // Read-only list of the current shortcuts.
        this._shortcutLabels = new Map();
        const shortcuts = new PopupMenu.PopupMenuSection();
        for (const [key, title] of MENU_SHORTCUTS) {
            const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
            item.add_child(new St.Label({
                text: _(title),
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const value = new St.Label({
                style_class: 'tvmode-menu-shortcut',
                y_align: Clutter.ActorAlign.CENTER,
            });
            item.add_child(value);
            this._shortcutLabels.set(key, value);
            shortcuts.addMenuItem(item);
        }
        this.menu.addMenuItem(shortcuts);
        this._syncShortcuts();
        this._settingsId = this._settings.connect('changed', () => this._syncShortcuts());

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const prefs = this.menu.addAction(_('TV Mode Settings'), () => {
            Main.panel.closeQuickSettings();
            extension.openPreferences();
        });
        prefs.visible = Main.sessionMode.allowSettings;

        this.connect('destroy', () => {
            this._settings.disconnect(this._settingsId);
            this._settings = null;
        });
    }

    _syncShortcuts() {
        for (const [key, label] of this._shortcutLabels)
            label.text = formatAccelerator(this._settings.get_strv(key)[0]);
    }
});

const TvModeIndicator = GObject.registerClass(
class TvModeIndicator extends SystemIndicator {
    constructor(extension) {
        super();

        this._indicator = this._addIndicator();
        this._indicator.iconName = 'video-display-symbolic';

        this.toggle = new TvModeToggle(extension);
        this.toggle.bind_property('checked',
            this._indicator, 'visible',
            GObject.BindingFlags.SYNC_CREATE);
        this.quickSettingsItems.push(this.toggle);
    }
});

export default class TvModeExtension extends Extension {
    enable() {
        this._tvMode = null;
        this._indicator = new TvModeIndicator(this);
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);

        this._settings = this.getSettings();
        this._indicator.toggle.connect('notify::checked', () => {
            // Remember the on/off state across logins. Turning the toggle
            // (or the exit shortcut) off keeps TV mode off until it is
            // turned on again; a fresh install starts on (schema default).
            this._settings.set_boolean('active', this._indicator.toggle.checked);
            this._sync();
        });
        const restore = () => {
            this._indicator.toggle.checked = this._settings.get_boolean('active');
        };
        if (Main.layoutManager._startingUp) {
            // At login GNOME zooms into the overview (~2s) before it is
            // "started". Waiting for that showed the normal shell first.
            // Instead: skip the overview animation (GNOME then just fades
            // the UI in, 0.5s) and turn on as soon as the screen is set up,
            // right before that fade, so TV mode is the first thing shown.
            if (this._settings.get_boolean('active')) {
                if (Main.sessionMode.hasOverview) {
                    Main.sessionMode.hasOverview = false;
                    this._restoreOverview = true;
                }
                // Black screen right now, before GNOME draws anything. It
                // stays until GNOME has fully started, then fades out.
                if (!Main.sessionMode.isLocked) {
                    this._bootIntro = new TvIntro(this._settings.get_string('intro-text'), () => {
                        this._bootIntro = null;
                        this._tvMode?.introDone();
                    });
                    this._bootIntro.play();
                }
            }
            this._startupIds = [
                Main.layoutManager.connect('startup-prepared', () => restore()),
                Main.layoutManager.connect('startup-complete', () => this._endStartup()),
            ];
        } else {
            restore();
        }
    }

    _endStartup() {
        for (const id of this._startupIds ?? [])
            Main.layoutManager.disconnect(id);
        this._startupIds = null;
        if (this._restoreOverview) {
            Main.sessionMode.hasOverview = true;
            this._restoreOverview = false;
        }
    }

    disable() {
        this._endStartup();
        this._bootIntro?.destroy();
        this._bootIntro = null;
        this._stopTvMode();
        this._indicator.quickSettingsItems.forEach(item => item.destroy());
        this._indicator.destroy();
        this._indicator = null;
        this._settings = null;
    }

    _sync() {
        if (this._indicator.toggle.checked && !this._tvMode) {
            this._tvMode = new TvMode(this.getSettings(), () => {
                this._indicator.toggle.checked = false;
            });
            // The login intro is already up: don't show a second one.
            this._tvMode.start(!this._bootIntro);
        } else if (!this._indicator.toggle.checked) {
            this._stopTvMode();
        }
    }

    _stopTvMode() {
        // Clear first: stop() can trigger signals that ask to exit again.
        const tvMode = this._tvMode;
        this._tvMode = null;
        tvMode?.stop();
    }
}
