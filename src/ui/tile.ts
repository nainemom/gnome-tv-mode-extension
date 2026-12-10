import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import type Shell from 'gi://Shell';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {AppMenu} from 'resource:///org/gnome/shell/ui/appMenu.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {cssColor, iconColor, type Rgb, tileGradient} from '../lib/color.js';
import {coverFrame} from '../lib/geometry.js';
import {ALL_MOUSE_BUTTONS, verticalBox} from './compat.js';
import {createRoundedCorners} from './roundedCorners.js';
import {SignalTracker} from './signals.js';

const TILE_ICON_SIZE = 76;
const NORMAL_TILE_ICON_SIZE = 56;
const SMALL_TILE_ICON_SIZE = 36;
// Large tiles' tint: the icon's color is read from it at this size.
const TINT_SAMPLE_SIZE = 32;
const TINT_ALPHA = 0.35;
// Holding Enter on a tile this long opens its menu.
const MENU_HOLD_TIME = 500;
const WINDOW_TITLE_ICON_SIZE = 24;
// Keep in sync with .tvmode-window-preview's border-radius.
const WINDOW_PREVIEW_RADIUS = 16;

export const ACTIVATE_KEYS: readonly number[] = [
    Clutter.KEY_Return,
    Clutter.KEY_KP_Enter,
    Clutter.KEY_ISO_Enter,
    Clutter.KEY_space,
];

let iconTheme: St.IconTheme | null = null;

/** The app icon's color, or null if its pixels can't be read. */
function appIconColor(app: Shell.App): Rgb | null {
    try {
        iconTheme ??= new St.IconTheme();
        const info = iconTheme.lookup_by_gicon(
            app.get_icon(),
            TINT_SAMPLE_SIZE,
            St.IconLookupFlags.FORCE_SIZE,
        );
        const pixbuf = info?.load_icon();
        if (!pixbuf) return null;
        return iconColor(
            pixbuf.get_pixels(),
            pixbuf.get_width(),
            pixbuf.get_height(),
            pixbuf.get_rowstride(),
            pixbuf.get_n_channels(),
        );
    } catch {
        return null;
    }
}

/**
 * Places a window's clone so the window's frame (not its shadows or other
 * buffer margins) covers the container, centered and cropped to fit.
 */
class WindowCloneLayout extends Clutter.LayoutManager {
    static {
        GObject.registerClass(this);
    }

    private readonly _win: Meta.Window;

    constructor(win: Meta.Window) {
        super();
        this._win = win;
    }

    override vfunc_get_preferred_width(): [number, number] {
        return [0, 0];
    }

    override vfunc_get_preferred_height(): [number, number] {
        return [0, 0];
    }

    override vfunc_allocate(container: Clutter.Actor, box: Clutter.ActorBox): void {
        const [width, height] = box.get_size();
        const rect = coverFrame(
            {x: box.x1, y: box.y1, width, height},
            this._win.get_frame_rect(),
            this._win.get_buffer_rect(),
        );
        if (!rect) return;
        const childBox = new Clutter.ActorBox();
        childBox.set_origin(rect.x, rect.y);
        childBox.set_size(rect.width, rect.height);
        for (const child of container.get_children()) child.allocate(childBox);
    }
}

type AppMenuParams = ConstructorParameters<typeof AppMenu>[2];
// The option is showSingleWindows (plural) in every version; the typings
// copy a typo from GNOME's doc comment.
const APP_MENU_PARAMS = {favoritesSection: true, showSingleWindows: true} as unknown as AppMenuParams;

export type TileSize = 'small' | 'normal' | 'large';

const TILE_ICON_SIZES: Readonly<Record<TileSize, number>> = {
    small: SMALL_TILE_ICON_SIZE,
    normal: NORMAL_TILE_ICON_SIZE,
    large: TILE_ICON_SIZE,
};

const TILE_STYLE_CLASSES: Readonly<Record<TileSize, string>> = {
    small: 'tvmode-tile tvmode-tile-small',
    normal: 'tvmode-tile',
    large: 'tvmode-tile tvmode-tile-large',
};

/**
 * A tall app tile: icon and name. Click/Enter opens the app (or brings it
 * back), middle click opens a new window, right click / Menu key / holding
 * Enter shows GNOME's app menu.
 *
 * Given a window, the tile stands for that window instead: a live preview
 * and the window title (kept up to date); Click/Enter brings that window
 * back, switching to its workspace.
 */
export class TvTile extends St.Button {
    static {
        GObject.registerClass(this);
    }

    readonly app: Shell.App;
    readonly window: Meta.Window | null;
    /** Identifies the tile across home rebuilds (to restore focus). */
    readonly focusId: string;
    /** Called right before the tile opens its app or window. */
    onLaunch: (() => void) | null = null;
    /** An extra item at the end of an app tile's menu. Set before the menu first opens. */
    menuAction: {readonly label: string; readonly activate: () => void} | null = null;

    private _menu: PopupMenu.PopupMenu | null = null;
    private _menuManager: PopupMenu.PopupMenuManager | null = null;
    private _holdId = 0;
    /** When Enter/Space went down (event time, ms). */
    private _pressTime = 0;
    private _focusOnRelease = false;
    private readonly _windowSignals = new SignalTracker();

    /**
     * An app tile's size: small for less important rows, large (bigger,
     * tinted with its icon's color) for the pinned row.
     */
    constructor(app: Shell.App, win: Meta.Window | null = null, {size = 'normal' as TileSize} = {}) {
        super({
            style_class: win ? 'tvmode-window-tile' : TILE_STYLE_CLASSES[size],
            can_focus: true,
            reactive: true,
            track_hover: true,
            button_mask: ALL_MOUSE_BUTTONS,
        });
        this.app = app;
        this.window = win;
        this.focusId = win ? `window:${win.get_id()}` : app.get_id();

        this.set_child(
            win ? this._buildWindowCard(app, win) : this._buildAppTile(app, TILE_ICON_SIZES[size]),
        );
        if (!win && size === 'large') this._tintWithIcon(app);

        this.connect('popup-menu', () => this.popupMenu());
        // Connected before the menu exists, so these run ahead of the key
        // handler GNOME's PopupMenu adds to its source (which toggles the
        // menu on Enter).
        this.connect('key-press-event', (_a, event) => this._onKeyPress(event));
        this.connect('key-release-event', (_a, event) => this._onKeyRelease(event));
        this.connect('key-focus-out', () => this._cancelHold());
        this.connect('destroy', () => {
            this._cancelHold();
            this._windowSignals.disconnectAll();
            this._menu?.destroy();
            this._menu = null;
        });
    }

    /** Icon and app name side by side. */
    private _buildAppTile(app: Shell.App, iconSize: number): St.BoxLayout {
        const box = new St.BoxLayout({
            style_class: 'tvmode-tile-box',
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(
            new St.Bin({
                child: app.create_icon_texture(iconSize),
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }),
        );

        const labelBox = new St.BoxLayout({
            ...verticalBox(),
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

    /** Tint the tile with its icon's color (see lib/color.ts). */
    private _tintWithIcon(app: Shell.App): void {
        const color = appIconColor(app);
        if (!color) return;
        const {top, bottom} = tileGradient(color);
        this.style =
            'background-gradient-direction: vertical;' +
            `background-gradient-start: ${cssColor(top, TINT_ALPHA)};` +
            `background-gradient-end: ${cssColor(bottom, TINT_ALPHA)};`;
    }

    /** A live preview of the window, and the app icon and window title below. */
    private _buildWindowCard(app: Shell.App, win: Meta.Window): St.BoxLayout {
        const card = new St.BoxLayout({
            ...verticalBox(),
            style_class: 'tvmode-window-card',
        });

        const preview = new St.Widget({
            style_class: 'tvmode-window-preview',
            layout_manager: new Clutter.BinLayout(),
        });
        const actor = win.get_compositor_private();
        if (actor instanceof Meta.WindowActor) {
            const holder = new St.Widget({
                layout_manager: new WindowCloneLayout(win),
                clip_to_allocation: true,
                x_expand: true,
                y_expand: true,
            });
            holder.add_child(new Clutter.Clone({source: actor}));
            this._windowSignals.add(
                win,
                win.connect('size-changed', () => holder.queue_relayout()),
            );

            const corners = createRoundedCorners();
            holder.add_effect(corners);
            holder.connect('notify::allocation', () => {
                const [width, height] = holder.get_allocation_box().get_size();
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                corners.setBounds(width, height, WINDOW_PREVIEW_RADIUS * scale);
            });
            preview.add_child(holder);
        } else {
            // No window actor to show: a big icon instead.
            preview.add_child(
                new St.Bin({
                    child: app.create_icon_texture(TILE_ICON_SIZE),
                    x_expand: true,
                    y_expand: true,
                }),
            );
        }
        card.add_child(preview);

        // Title row: app icon, then the window title.
        const titleRow = new St.BoxLayout({style_class: 'tvmode-window-title-row'});
        titleRow.add_child(
            new St.Bin({
                child: app.create_icon_texture(WINDOW_TITLE_ICON_SIZE),
                y_align: Clutter.ActorAlign.CENTER,
            }),
        );
        const label = new St.Label({
            style_class: 'tvmode-window-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const syncTitle = (): void => {
            label.text = win.get_title() || app.get_name();
        };
        syncTitle();
        this._windowSignals.add(win, win.connect('notify::title', syncTitle));
        titleRow.add_child(label);
        card.add_child(titleRow);

        return card;
    }

    /**
     * Enter/Space: a tap activates on release, holding opens the menu.
     * Tap or hold is told by the key events' own times: a busy shell can
     * run the hold timer before a release that is already waiting.
     */
    private _onKeyPress(event: Clutter.Event): boolean {
        if (!ACTIVATE_KEYS.includes(event.get_key_symbol())) return Clutter.EVENT_PROPAGATE;
        const repeated = (event.get_flags() & Clutter.EventFlags.FLAG_REPEATED) !== 0;
        if (!repeated && !this._holdId) {
            this._pressTime = event.get_time();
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

    /** True when the key went up before a hold (by the events' times). */
    private _wasTap(release: Clutter.Event): boolean {
        return release.get_time() - this._pressTime < MENU_HOLD_TIME;
    }

    private _onKeyRelease(event: Clutter.Event): boolean {
        if (!ACTIVATE_KEYS.includes(event.get_key_symbol())) return Clutter.EVENT_PROPAGATE;
        if (this._holdId) {
            this._cancelHold();
            this.vfunc_clicked(Clutter.BUTTON_PRIMARY);
        }
        return Clutter.EVENT_STOP;
    }

    private _cancelHold(): void {
        if (this._holdId) GLib.source_remove(this._holdId);
        this._holdId = 0;
    }

    override vfunc_clicked(button: number): void {
        if (button === Clutter.BUTTON_SECONDARY) {
            this.popupMenu();
            return;
        }
        if (button === Clutter.BUTTON_MIDDLE && this.app.can_open_new_window()) {
            this.onLaunch?.();
            this.app.open_new_window(-1);
        } else if (this.window) {
            this._showWindow(this.window);
        } else {
            // Leave home for the app's black shell before the app shows up.
            this.onLaunch?.();
            this.app.activate();
        }
    }

    private _showWindow(win: Meta.Window): void {
        this.onLaunch?.();
        Main.activateWindow(win);
    }

    /**
     * An open app's tile: just Show and Quit. An app tile: GNOME's app
     * menu, plus menuAction.
     */
    private _createMenu(): PopupMenu.PopupMenu {
        const win = this.window;
        if (win) {
            const menu = new PopupMenu.PopupMenu(this, 0.5, St.Side.TOP);
            menu.actor.add_style_class_name('app-menu');
            menu.addAction(_('Show'), () => this._showWindow(win));
            menu.addAction(_('Quit'), () => this.app.request_quit());
            return menu;
        }
        const menu = new AppMenu(this, St.Side.TOP, APP_MENU_PARAMS);
        menu.setApp(this.app);
        if (this.menuAction) {
            const {label, activate} = this.menuAction;
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            menu.addAction(label, activate);
        }
        return menu;
    }

    popupMenu(focusItem = true): void {
        let menu = this._menu;
        if (!menu) {
            menu = this._createMenu();
            this._menuManager = new PopupMenu.PopupMenuManager(this);
            this._menuManager.addMenu(menu);
            Main.uiGroup.add_child(menu.actor);
            // Opened by holding Enter: focus the first item once it's let go.
            // A release that came too soon for a hold was a tap after all
            // (the hold timer ran late): close the menu and activate.
            menu.actor.connect('key-release-event', (_a, event) => {
                if (!this._focusOnRelease || !ACTIVATE_KEYS.includes(event.get_key_symbol()))
                    return Clutter.EVENT_PROPAGATE;
                if (this._wasTap(event)) {
                    this._focusOnRelease = false;
                    this._menu?.close(BoxPointer.PopupAnimation.NONE);
                    this.vfunc_clicked(Clutter.BUTTON_PRIMARY);
                    return Clutter.EVENT_STOP;
                }
                this._focusMenu();
                return Clutter.EVENT_PROPAGATE;
            });
            this._menu = menu;
        }
        menu.open(BoxPointer.PopupAnimation.FULL);
        if (focusItem) this._focusMenu();
        else this._focusOnRelease = true;
    }

    private _focusMenu(): void {
        this._focusOnRelease = false;
        this._menu?.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
    }
}
