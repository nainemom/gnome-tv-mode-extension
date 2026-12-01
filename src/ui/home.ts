/**
 * The home screen. It lives in GNOME's background group (the wallpaper
 * layer, which Mutter always keeps below every window), so it is visible
 * exactly when no window covers it, and never hides windows itself.
 *
 * Rows of app tiles:
 *   row 1: the top bar (clock on the left, status icons on the right)
 *   top half: the wallpaper, sharp and in color (heroWallpaper.ts)
 *   row 2: open apps (one tile per window, from all workspaces), if any;
 *          untitled; grows in with the first window and collapses away
 *          with the last
 *   row 3: pinned (the apps pinned to GNOME's dash, in the dash's order),
 *          drawn as bigger tiles; untitled
 *   then one row per app category (Games, Media, Internet, ...)
 *   last: hidden apps ("Hide" in a tile's menu; "Unhide" brings them back),
 *         only shown while the keyboard is on it (Down from the last row)
 */
import Clutter from 'gi://Clutter';
import type Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {CATEGORY_ROWS, groupByCategory} from '../lib/categories.js';
import {scrollBy, scrollTarget} from '../lib/geometry.js';
import {closestIndex, nextRow, stepInRow} from '../lib/navigation.js';
import {isAppWindow} from './apps.js';
import {verticalBox} from './compat.js';
import {HeroWallpaper} from './heroWallpaper.js';
import {SignalTracker} from './signals.js';
import {ACTIVATE_KEYS, type TileSize, TvTile} from './tile.js';

const SCROLL_TIME = 200;
// Focusing one of the first this many rows keeps the page scrolled to the top.
const UNSCROLLED_ROWS = 2;
const ROW_SNAP_OFFSET = 40;
// How many rows fit below the wallpaper when home is scrolled to the top:
// the rows start just high enough to show this many (a fraction shows part
// of the next one, hinting there's more below).
const ROWS_SHOWN = 2.5;
// The wallpaper behind the rows: blurred by this radius (pixels), mostly
// drained of color (0-1) and darkened (0-1).
const WALLPAPER_BLUR = 60;
const WALLPAPER_GRAY = 0.7;
const WALLPAPER_DARKEN = 0.45;
const BLUR_EFFECT = 'tvmode-wallpaper-blur';
const GRAY_EFFECT = 'tvmode-wallpaper-gray';
const DIM_EFFECT = 'tvmode-wallpaper-dim';

const ARROWS: ReadonlyMap<number, readonly [dx: number, dy: -1 | 0 | 1]> = new Map([
    [Clutter.KEY_Up, [0, -1]],
    [Clutter.KEY_Down, [0, 1]],
    [Clutter.KEY_Left, [-1, 0]],
    [Clutter.KEY_Right, [1, 0]],
]);

/**
 * Ease an adjustment so [start, end] (plus margin) is in view. Works from
 * the target of a running animation, so fast key repeats don't drift.
 */
function scrollIntoView(adjustment: St.Adjustment, start: number, end: number, margin: number): void {
    const final: unknown = adjustment.get_transition('value')?.get_interval().peek_final_value();
    const value = typeof final === 'number' ? final : adjustment.value;
    const range = {lower: adjustment.lower, upper: adjustment.upper, pageSize: adjustment.page_size};
    const target = scrollTarget(range, value, start, end, margin);
    if (target !== value) {
        adjustment.ease(target, {
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            duration: SCROLL_TIME,
        });
    }
}

function centerX(actor: Clutter.Actor): number {
    const [x] = actor.get_transformed_position();
    const [w] = actor.get_transformed_size();
    return x + w / 2;
}

/** A tile's app, and the window when the tile stands for one. */
interface Entry {
    readonly app: Shell.App;
    readonly win: Meta.Window | null;
}

/**
 * A row of tiles. Rows are made once and kept; a refresh only adds, drops
 * and reorders tiles, so the tile with the keyboard focus stays put.
 */
interface Row {
    readonly key: string;
    readonly section: St.BoxLayout;
    readonly scrollView: St.ScrollView;
    readonly box: St.BoxLayout;
    readonly size: TileSize;
    /** Kept out of sight until the keyboard moves onto it. */
    readonly onlyWhenFocused: boolean;
    items: TvTile[];
    /** Tiles still on screen while the row collapses away (open apps row). */
    leaving: TvTile[];
}

function tileId(app: Shell.App, win: Meta.Window | null): string {
    return win ? `window:${win.get_id()}` : app.get_id();
}

export class TvHome {
    readonly actor: St.BoxLayout;

    private readonly _settings: Gio.Settings;
    private readonly _onLaunch: () => void;
    private readonly _appSystem = Shell.AppSystem.get_default();
    private readonly _favorites = AppFavorites.getAppFavorites();
    private readonly _bgGroup = Main.layoutManager._backgroundGroup;
    private readonly _scrollView: St.ScrollView;
    private readonly _list: St.BoxLayout;
    private readonly _signals = new SignalTracker();
    private readonly _topSpace = new St.Widget();
    private readonly _hero = new HeroWallpaper();
    private readonly _rows: Row[] = [];
    /** The last focused tile: its row key and focusId. */
    private _lastFocus: {row: string; id: string} | null = null;
    private _refreshId = 0;
    /** Make every tile again on the next refresh (apps installed or changed). */
    private _remakeTiles = false;

    constructor(settings: Gio.Settings, onLaunch: () => void) {
        this._settings = settings;
        this._onLaunch = onLaunch;

        this.actor = new St.BoxLayout({
            ...verticalBox(),
            style_class: 'tvmode-home',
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
            ...verticalBox(),
            style_class: 'tvmode-rows',
            x_expand: true,
        });
        this._scrollView.child = this._list;
        this._list.add_child(this._topSpace);
        // No title on open apps and pinned: the tiles speak for themselves.
        this._addRow('windows', null);
        this._addRow('pinned', null, {size: 'large'});
        for (const row of CATEGORY_ROWS) this._addRow(row.title, _(row.title));
        this._addRow('hidden', _('Hidden'), {size: 'small', onlyWhenFocused: true});
        this.actor.add_child(this._scrollView);
        this._bgGroup.add_child(this.actor);
        this._bgGroup.insert_child_below(this._hero.actor, this.actor);

        const invalidate = (): void => this._invalidate();
        const relayout = (): void => this._relayout();
        const signals = this._signals;
        signals.add(
            this._appSystem,
            this._appSystem.connect('installed-changed', () => {
                this._remakeTiles = true;
                this._invalidate();
            }),
        );
        signals.add(this._appSystem, this._appSystem.connect('app-state-changed', invalidate));
        signals.add(this._favorites, this._favorites.connect('changed', invalidate));
        // Open apps row: windows coming and going (closing is watched per tile).
        signals.add(global.display, global.display.connect('window-created', invalidate));
        // A window often isn't matched to its app yet when created (and one
        // that never takes the focus gives no other reason to look again):
        // also when it shows up, and when the app it belongs to is known.
        signals.add(global.window_manager, global.window_manager.connect('map', invalidate));
        const tracker = Shell.WindowTracker.get_default();
        signals.add(tracker, tracker.connect('tracked-windows-changed', invalidate));
        // ...and their most-recently-used order.
        signals.add(global.display, global.display.connect('notify::focus-window', invalidate));
        signals.add(Main.layoutManager, Main.layoutManager.connect('monitors-changed', relayout));
        signals.add(Main.panel, Main.panel.connect('notify::height', relayout));
        // The sharp wallpaper ends where the rows start, also while that moves.
        signals.add(
            this._topSpace,
            this._topSpace.connect('notify::height', () => this._syncHero()),
        );
        // The sharp wallpaper fades away as the rows scroll up over it.
        const vadjustment = this._scrollView.vadjustment;
        signals.add(
            vadjustment,
            vadjustment.connect('notify::value', () =>
                this._hero.setScrolled(vadjustment.value, this._topSpace.height),
            ),
        );
        // New wallpaper actors get added on top; stay above them.
        signals.add(
            this._bgGroup,
            this._bgGroup.connect('child-added', (_group, child) => {
                if (child !== this.actor && child !== this._hero.actor) {
                    this._bgGroup.set_child_above_sibling(this._hero.actor, null);
                    this._bgGroup.set_child_above_sibling(this.actor, null);
                    this._blurWallpaper(child);
                }
            }),
        );
        signals.add(this._settings, this._settings.connect('changed::hidden-apps', invalidate));
        // Put rows shown only while focused away once the keyboard moves on
        // within home (not when it goes to the tile's menu or an app).
        signals.add(
            global.stage,
            global.stage.connect('notify::key-focus', () => {
                const focus = global.stage.key_focus;
                if (!focus || !this.hasFocus()) return;
                for (const row of this._rows) {
                    if (row.onlyWhenFocused && !row.section.contains(focus)) this._conceal(row);
                }
            }),
        );
        this._blurWallpapers();

        this._relayout();
        this._refresh(false);
    }

    destroy(): void {
        this._signals.disconnectAll();
        this._hero.destroy();
        if (this._refreshId) GLib.source_remove(this._refreshId);
        this._refreshId = 0;
        for (const child of this._bgGroup.get_children()) {
            for (const name of [BLUR_EFFECT, GRAY_EFFECT, DIM_EFFECT]) child.remove_effect_by_name(name);
        }
        this.actor.destroy();
    }

    /** Blur, gray and darken every wallpaper actor (one per monitor). */
    private _blurWallpapers(): void {
        for (const child of this._bgGroup.get_children()) {
            if (child !== this.actor && child !== this._hero.actor) this._blurWallpaper(child);
        }
    }

    private _blurWallpaper(actor: Clutter.Actor): void {
        if (actor.get_effect(BLUR_EFFECT)) return;
        actor.add_effect_with_name(
            BLUR_EFFECT,
            new Shell.BlurEffect({mode: Shell.BlurMode.ACTOR, radius: WALLPAPER_BLUR}),
        );
        actor.add_effect_with_name(GRAY_EFFECT, new Clutter.DesaturateEffect({factor: WALLPAPER_GRAY}));
        const dim = new Clutter.BrightnessContrastEffect();
        dim.set_brightness(-WALLPAPER_DARKEN);
        actor.add_effect_with_name(DIM_EFFECT, dim);
    }

    /** Cover the primary monitor, leaving room for the top bar (row 1). */
    private _relayout(): void {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;
        this.actor.set_position(monitor.x, monitor.y);
        this.actor.set_size(monitor.width, monitor.height);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this.actor.style = `padding-top: ${Math.round(Main.panel.height / scale)}px;`;
        this._syncTopSpace();
    }

    /**
     * Start the rows low enough to leave the wallpaper in view, but high
     * enough that ROWS_SHOWN rows fit on screen. The space above is part of
     * the scrolled list (a spacer, not padding: see stylesheet.css), so the
     * rows scroll up into it.
     */
    private _syncTopSpace(): void {
        this._topSpace.remove_transition('height');
        this._topSpace.height = this._topSpaceTarget();
        this._syncHero();
    }

    private _topSpaceTarget(): number {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return this._topSpace.height;
        const viewport =
            monitor.height - Main.panel.height - this._scrollView.get_theme_node().get_padding(St.Side.TOP);
        return Math.max(0, Math.round(viewport - this._rowsHeight(ROWS_SHOWN)));
    }

    private _syncHero(): void {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;
        this._hero.relayout((Main.panel.height + this._topSpace.height) / monitor.height);
    }

    /**
     * The height of the first `count` shown rows (a fraction counts part of
     * the next row) and the spacing between them. Missing rows count as
     * high as the last one.
     */
    private _rowsHeight(count: number): number {
        const heights = this._shownRows()
            .slice(0, Math.ceil(count))
            .map(row => row.section.get_preferred_height(-1)[1]);
        const last = heights.at(-1);
        if (last === undefined) return 0;
        while (heights.length < Math.ceil(count)) heights.push(last);
        const spacing = this._list.get_theme_node().get_length('spacing');
        let total = 0;
        heights.forEach((height, i) => {
            const part = Math.min(1, count - i);
            total += height * part + (i > 0 ? spacing : 0);
        });
        return total;
    }

    /** True while the keyboard is on home (tiles or top bar row). */
    hasFocus(): boolean {
        const focus = global.stage.key_focus;
        if (!focus) return false;
        return this.actor.contains(focus) || this._panelItems().some(item => item.contains(focus));
    }

    /** Rows that have tiles, shown or (hidden row) waiting to be. */
    private _filledRows(): Row[] {
        return this._rows.filter(row => row.items.length > 0);
    }

    private _shownRows(): Row[] {
        return this._filledRows().filter(row => row.section.visible);
    }

    private _invalidate(): void {
        if (this._refreshId) return;
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshId = 0;
            const hadFocus = this.hasFocus();
            this._refresh(true);
            // Only when the focused tile went away: moving the focus
            // otherwise makes it blink and scroll.
            const focus = global.stage.key_focus;
            const onTile =
                focus !== null && this._navRows().some(items => items.some(i => i.contains(focus)));
            if (hadFocus && !onTile) this.focusDefault();
            return GLib.SOURCE_REMOVE;
        });
    }

    // ---- Rows ----

    private _addRow(
        key: string,
        title: string | null,
        {size = 'normal' as TileSize, onlyWhenFocused = false} = {},
    ): void {
        const section = new St.BoxLayout({
            ...verticalBox(),
            style_class: 'tvmode-section',
            visible: false,
        });
        if (title) section.add_child(new St.Label({style_class: 'tvmode-section-title', text: title}));

        const scrollView = new St.ScrollView({
            style_class: 'tvmode-row-scroll',
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            enable_mouse_scrolling: false,
            x_expand: true,
            clip_to_allocation: true,
        });
        // Horizontal wheel/touchpad scrolls the row; vertical goes to the page.
        scrollView.connect('scroll-event', (_actor, event) => this._onRowScroll(scrollView, event));
        // Draw tiles into the row's side padding (clipping happens at the
        // scroll view's edge instead), so tiles reach the screen edge.
        const box = new St.BoxLayout({
            style_class: size === 'normal' ? 'tvmode-row' : `tvmode-row tvmode-row-${size}`,
            clip_to_view: false,
        });
        scrollView.child = box;
        section.add_child(scrollView);

        this._rows.push({key, section, scrollView, box, size, onlyWhenFocused, items: [], leaving: []});
        this._list.add_child(section);
    }

    private _row(key: string): Row | undefined {
        return this._rows.find(row => row.key === key);
    }

    /** Bring every row up to date. `animate`: grow/collapse the open apps row. */
    private _refresh(animate: boolean): void {
        const hiddenIds = new Set(this._settings.get_strv('hidden-apps'));
        const shown = (app: Shell.App): boolean => !hiddenIds.has(app.get_id());

        const installed = this._appSystem
            .get_installed()
            .filter(info => info.should_show())
            .flatMap(info => {
                const id = info.get_id();
                const app = id ? this._appSystem.lookup_app(id) : null;
                return app ? [app] : [];
            })
            .sort((a, b) => a.get_name().localeCompare(b.get_name()));

        // Every open window, from all workspaces, most recently used first.
        const tracker = Shell.WindowTracker.get_default();
        const windows = global.display
            .get_tab_list(Meta.TabList.NORMAL, null)
            .filter(isAppWindow)
            .flatMap((win): Entry[] => {
                const app = tracker.get_window_app(win);
                return app ? [{app, win}] : [];
            });

        const entries = new Map<string, readonly Entry[]>([
            ['windows', windows],
            // The apps pinned to GNOME's dash ("Pin to Dash" in a tile's menu).
            ['pinned', this._favorites.getFavorites().filter(shown).map(appEntry)],
            // Hidden apps that are still installed (and not hidden by the system).
            ['hidden', installed.filter(app => !shown(app)).map(appEntry)],
        ]);
        const byCategory = groupByCategory(installed.filter(shown), app =>
            app.get_app_info()?.get_categories(),
        );
        CATEGORY_ROWS.forEach((row, i) => {
            entries.set(row.title, (byCategory[i] ?? []).map(appEntry));
        });

        const remake = this._remakeTiles;
        this._remakeTiles = false;
        const windowsRow = this._row('windows');
        const windowsShown = !!windowsRow && windowsRow.items.length > 0;
        for (const row of this._rows) this._setTiles(row, entries.get(row.key) ?? [], remake);

        if (windowsRow && animate && windowsShown !== windowsRow.items.length > 0)
            this._animateWindowsRow(windowsRow);
        else {
            // No animation (first build): just show it.
            if (windowsRow?.items.length) windowsRow.section.show();
            if (!this._topSpace.get_transition('height')) this._syncTopSpace();
        }
    }

    /** Give the row one tile per entry, in order, reusing the tiles it has. */
    private _setTiles(row: Row, entries: readonly Entry[], remake: boolean): void {
        const old = new Map(row.items.map(tile => [tile.focusId, tile]));
        const items = entries.map(({app, win}) => {
            const tile = remake ? undefined : old.get(tileId(app, win));
            if (tile && tile.app === app) {
                old.delete(tile.focusId);
                return tile;
            }
            return this._createTile(row, app, win);
        });
        // The open apps row collapsing away keeps its last tiles until it's gone.
        if (row.key === 'windows' && items.length === 0) {
            for (const tile of old.values()) {
                tile.reactive = false;
                tile.can_focus = false;
                row.leaving.push(tile);
            }
        } else {
            for (const tile of [...old.values(), ...row.leaving]) tile.destroy();
            row.leaving = [];
        }
        items.forEach((tile, i) => {
            if (row.box.get_child_at_index(i) !== tile) row.box.set_child_at_index(tile, i);
        });
        row.items = items;

        if (items.length === 0 && row.leaving.length === 0) row.section.hide();
        else if (!row.onlyWhenFocused && row.key !== 'windows') row.section.show();
    }

    private _createTile(row: Row, app: Shell.App, win: Meta.Window | null): TvTile {
        const tile = new TvTile(app, win, {size: row.size});
        tile.onLaunch = this._onLaunch;
        if (!win) {
            const isHidden = row.key === 'hidden';
            tile.menuAction = {
                label: isHidden ? _('Unhide') : _('Hide'),
                activate: () => this._setHidden(app, !isHidden),
            };
        } else {
            const id = win.connect('unmanaged', () => this._invalidate());
            tile.connect('destroy', () => win.disconnect(id));
        }
        tile.connect('key-focus-in', () => {
            this._lastFocus = {row: row.key, id: tile.focusId};
            this._scrollToTile(row, tile);
        });
        row.box.add_child(tile);
        return tile;
    }

    /**
     * Grow the open apps row in when its first window shows up and collapse
     * it away when its last one goes (from wherever it is, if it was still
     * moving), easing the space above along so the rows below glide instead
     * of jumping.
     */
    private _animateWindowsRow(row: Row): void {
        const section = row.section;
        const show = row.items.length > 0;
        const wasVisible = section.visible;
        const fromHeight = wasVisible ? section.height : 0;
        const fromOpacity = wasVisible ? section.opacity : 0;
        section.remove_all_transitions();
        if (show) {
            section.height = -1;
            section.show();
        }
        // With the row at its full size (or already left out when going).
        const target = this._topSpaceTarget();
        const toHeight = show ? section.get_preferred_height(-1)[1] : 0;

        // The list's spacing comes and goes with the row: make up for it.
        const spacing = this._list.get_theme_node().get_length('spacing');
        this._topSpace.remove_transition('height');
        if (!wasVisible) this._topSpace.height -= spacing;
        this._topSpace.ease({
            height: target + (show ? 0 : spacing),
            duration: SCROLL_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        section.clip_to_allocation = true;
        section.height = fromHeight;
        section.opacity = fromOpacity;
        section.ease({
            height: toHeight,
            opacity: show ? 255 : 0,
            duration: SCROLL_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!show) {
                    section.hide();
                    section.opacity = 255;
                    for (const tile of row.leaving) tile.destroy();
                    row.leaving = [];
                }
                section.height = -1;
                section.clip_to_allocation = false;
                this._syncTopSpace();
            },
        });
    }

    /** Hide the app from home's app rows, or bring it back. */
    private _setHidden(app: Shell.App, hide: boolean): void {
        const id = app.get_id();
        const ids = this._settings.get_strv('hidden-apps').filter(other => other !== id);
        if (hide) ids.push(id);
        this._settings.set_strv('hidden-apps', ids);
    }

    /** Show a row kept out of sight, laid out at once so it can be measured and focused. */
    private _reveal(row: Row): void {
        if (!row.onlyWhenFocused) return;
        const section = row.section;
        if (section.visible && !section.get_transition('height')) return;
        // Stop a running _conceal() and start from its current opacity.
        section.remove_transition('height');
        section.height = -1;
        section.clip_to_allocation = false;
        if (!section.visible) section.opacity = 0;
        section.show();
        section.ease({opacity: 255, duration: SCROLL_TIME, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        // Getting the allocation of an actor that needs one lays out the stage now.
        section.get_allocation_box();
    }

    /**
     * Put a row shown only while focused away, collapsing it smoothly so the
     * rows above (and the page scroll) don't jump.
     */
    private _conceal(row: Row): void {
        const section = row.section;
        if (!section.visible || section.get_transition('height')) return;
        section.clip_to_allocation = true;
        section.ease({
            height: 0,
            opacity: 0,
            duration: SCROLL_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                section.hide();
                section.height = -1;
                section.opacity = 255;
                section.clip_to_allocation = false;
            },
        });
    }

    /**
     * Keep the focused tile in view with part of its neighbor showing, and
     * snap the focused row to the top of the page (like a TV launcher).
     * The first rows leave the page unscrolled, so the wallpaper stays in
     * view until the keyboard goes past them.
     */
    private _scrollToTile(row: Row, tile: TvTile): void {
        const {x1, x2} = tile.get_allocation_box();
        scrollIntoView(row.scrollView.hadjustment, x1, x2, (x2 - x1) * 0.75);

        const vadjustment = this._scrollView.vadjustment;
        const top =
            this._filledRows().indexOf(row) < UNSCROLLED_ROWS
                ? 0
                : row.section.get_allocation_box().y1 - ROW_SNAP_OFFSET;
        scrollIntoView(vadjustment, top, top + vadjustment.page_size, 0);
    }

    private _onRowScroll(scrollView: St.ScrollView, event: Clutter.Event): boolean {
        const direction = event.get_scroll_direction();
        let dx: number;
        if (direction === Clutter.ScrollDirection.SMOOTH) {
            const [sx, sy] = event.get_scroll_delta();
            if (Math.abs(sx) <= Math.abs(sy)) return Clutter.EVENT_PROPAGATE;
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
        adjustment.value = scrollBy(
            {lower: adjustment.lower, upper: adjustment.upper, pageSize: adjustment.page_size},
            adjustment.value,
            dx,
        );
        return Clutter.EVENT_STOP;
    }

    // ---- Keyboard navigation ----

    /** The top bar (clock on the left, status icons on the right) is the first row. */
    private _panelItems(): St.Widget[] {
        return [...Main.panel._leftBox.get_children(), ...Main.panel._rightBox.get_children()]
            .filter(container => container.visible)
            .map(container => (container instanceof St.Bin ? container.child : null))
            .filter(
                (button): button is St.Widget =>
                    button instanceof St.Widget && button.visible && button.reactive && button.can_focus,
            );
    }

    private _navRows(): Clutter.Actor[][] {
        return [this._panelItems(), ...this._rows.map(row => row.items)];
    }

    /**
     * Focus the window's tile in the open apps row. Remembered, so it still
     * wins if the row is rebuilt right after (e.g. the window is new).
     */
    focusWindow(win: Meta.Window): void {
        this._lastFocus = {row: 'windows', id: `window:${win.get_id()}`};
        this.focusDefault();
    }

    focusDefault(): void {
        const last = this._lastFocus;
        const filled = this._filledRows();
        const row = filled.find(r => r.key === last?.row) ?? filled[0];
        if (row) this._reveal(row);
        const item = row?.items.find(i => i.focusId === last?.id) ?? row?.items[0];
        (item ?? this._panelItems()[0])?.grab_key_focus();
    }

    /** Returns true if the key was handled. */
    handleKey(symbol: number): boolean {
        const focus = global.stage.key_focus;

        if (
            ACTIVATE_KEYS.includes(symbol) &&
            focus instanceof PanelMenu.Button &&
            this._panelItems().includes(focus)
        ) {
            const menu = focus.menu;
            if (menu instanceof PopupMenu.PopupMenu) {
                menu.toggle();
                if (menu.isOpen && menu.actor instanceof St.Widget)
                    menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
            }
            return true;
        }

        const arrow = ARROWS.get(symbol);
        if (!arrow) return false;

        const rows = this._navRows();
        const r = focus ? rows.findIndex(items => items.some(item => item.contains(focus))) : -1;
        const row = rows[r];
        if (!focus || !row) {
            this.focusDefault();
            return true;
        }
        const i = row.findIndex(item => item.contains(focus));
        const [dx, dy] = arrow;

        if (dx !== 0) {
            row[stepInRow(row.length, i, dx)]?.grab_key_focus();
            return true;
        }
        if (dy === 0) return true;

        const target = nextRow(
            rows.map(items => items.length),
            r,
            dy,
        );
        const targetRow = target === null ? undefined : rows[target];
        const current = row[i];
        if (!targetRow || !current) return true;
        // Row 0 is the top bar; the rest are this._rows.
        const targetTileRow = target === null ? undefined : this._rows[target - 1];
        if (targetTileRow) this._reveal(targetTileRow);

        // Pick the item in the next row that is closest horizontally.
        const next = targetRow[closestIndex(targetRow.map(centerX), centerX(current))];
        next?.grab_key_focus();
        if (target === 0)
            this._scrollView.vadjustment.ease(0, {
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                duration: SCROLL_TIME,
            });
        return true;
    }
}

function appEntry(app: Shell.App): Entry {
    return {app, win: null};
}
