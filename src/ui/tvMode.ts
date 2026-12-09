/**
 * TV mode itself: the home screen, window shells and shell tweaks, plus
 * the remote shortcuts. start() turns everything on, stop() undoes it all.
 */
import Clutter from 'gi://Clutter';
import type Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isAppWindow} from './apps.js';
import {TvHome} from './home.js';
import {HomeMenu, type MenuEntry} from './homeMenu.js';
import {TvIntro} from './intro.js';
import {SignalTracker} from './signals.js';
import {
    CursorHider,
    KeybindingFreer,
    OverviewBlocker,
    PanelTweaks,
    restoreSavedButtonLayout,
    WindowAnimationBlocker,
} from './tweaks.js';
import {WindowShells} from './windowShells.js';

// Shortcuts work in normal mode and while a menu is open,
// never on the lock screen.
const KEY_MODES = Shell.ActionMode.NORMAL | Shell.ActionMode.POPUP;

const BACK_KEYS: readonly number[] = [Clutter.KEY_Escape, Clutter.KEY_BackSpace];

/** The setting keys of the remote shortcuts. */
type ShortcutKey = 'shortcut-home';

/** A window with activate() shadowed on the instance while parked. */
type ActivatableWindow = {activate?: (time: number) => void};

/** Everything that only exists while TV mode runs. */
interface Running {
    readonly home: TvHome;
    readonly shells: WindowShells;
    readonly menu: HomeMenu;
}

/** GNOME's session actions (the power menu's), which the types leave out. */
interface SessionActions {
    readonly canLockScreen: boolean;
    readonly canLogout: boolean;
    readonly canRestart: boolean;
    readonly canPowerOff: boolean;
    activateLockScreen(): void;
    activateLogout(): void;
    activateRestart(): void;
    activatePowerOff(): void;
}

export class TvMode {
    private readonly _settings: Gio.Settings;
    private readonly _panel = new PanelTweaks();
    private readonly _overview = new OverviewBlocker();
    private readonly _animations = new WindowAnimationBlocker();
    private readonly _cursor = new CursorHider();
    private readonly _keybindings: KeybindingFreer;
    /** Accelerator action -> handler. */
    private readonly _actions = new Map<number, () => void>();
    private readonly _signals = new SignalTracker();
    private _running: Running | null = null;
    private _intro: TvIntro | null = null;
    private _syncId = 0;
    /** Timeout retrying the shortcuts that couldn't be grabbed yet. */
    private _regrabId = 0;
    /** Windows hidden by hand on going home (Mutter won't minimize them) -> unmanaged handler id. */
    private readonly _parked = new Map<Meta.Window, number>();

    constructor(settings: Gio.Settings) {
        this._settings = settings;
        restoreSavedButtonLayout(settings);
        this._keybindings = new KeybindingFreer(settings);
    }

    start(showIntro = true): void {
        this._panel.apply();
        this._overview.apply();
        this._animations.apply();
        this._cursor.apply();
        const shells = new WindowShells(() => this._queueSync());
        const home = new TvHome(this._settings, () => {
            shells.startLaunch();
            this._queueSync();
        });
        this._running = {home, shells, menu: new HomeMenu()};

        // Windows that were already open, then every new one.
        for (const actor of global.get_window_actors()) {
            const win = actor.get_meta_window();
            if (win) shells.track(win);
        }
        const display = global.display;
        const wm = global.window_manager;
        const queueSync = (): void => this._queueSync();
        this._signals.add(
            display,
            display.connect('window-created', (_d, win) => this._watchWindow(win)),
        );

        // Also on focus (catches anything missed above).
        this._signals.add(
            display,
            display.connect('notify::focus-window', () => {
                const win = display.focus_window;
                if (win && this._parked.has(win)) {
                    // An app tile was picked (the launch shell is up): that's
                    // the user bringing it back. Otherwise it's Mutter handing
                    // the focus to the next window after one was minimized or
                    // closed, and it doesn't know this one is out of sight.
                    if (this._running?.shells.launching) this._unpark(win);
                    else this._refuseFocus(win);
                } else if (win) {
                    this._trackWhenShown(win);
                }
                this._queueSync();
            }),
        );
        // A hidden window asking to be shown (e.g. the Extensions app when
        // its preferences are opened again).
        this._signals.add(
            display,
            display.connect('window-demands-attention', (_d, win) => {
                if (this._parked.has(win)) Main.activateWindow(win);
            }),
        );

        // Windows coming and going: hide or show the top bar, and when the
        // last window goes away, put the keyboard on home.
        this._signals.add(
            wm,
            wm.connect('map', (_wm, actor) => this._onMap(actor)),
        );
        this._signals.add(wm, wm.connect('unminimize', queueSync));
        this._signals.add(wm, wm.connect('minimize', queueSync));
        this._signals.add(wm, wm.connect('destroy', queueSync));
        this._signals.add(Main.sessionMode, Main.sessionMode.connect('updated', queueSync));
        this._signals.add(
            global.workspace_manager,
            global.workspace_manager.connect('active-workspace-changed', queueSync),
        );

        // Popups, notifications and menus can take the keyboard focus and
        // leave it nowhere when they close: check again whenever it moves.
        this._signals.add(global.stage, global.stage.connect('notify::key-focus', queueSync));
        this._signals.add(
            global.stage,
            global.stage.connect('captured-event', (_s, event) => this._onCapturedEvent(event)),
        );

        this._signals.add(
            display,
            display.connect('accelerator-activated', (_d, action) => this._actions.get(action)?.()),
        );
        // The Super key (GNOME's overview key) goes home too, so a regular
        // keyboard works like the remote. The overview itself stays blocked.
        this._signals.add(
            display,
            display.connect('overlay-key', () => {
                if (Main.actionMode & KEY_MODES) this._goHome();
            }),
        );
        this._grabShortcuts();
        this._signals.add(
            this._settings,
            this._settings.connect('changed', (_s, key) => {
                if (key.startsWith('shortcut-')) this._grabShortcuts();
            }),
        );

        this._queueSync();

        if (showIntro && !Main.sessionMode.isLocked) {
            this._intro = new TvIntro(this._settings.get_string('intro-text'), () => {
                this._intro = null;
                // The modal grab moved the keyboard focus around: put it back on home.
                this._queueSync();
            });
            this._intro.play();
        }
    }

    /**
     * An intro shown from outside (the login one) went away: the keyboard
     * focus may have moved, so put it back on home.
     */
    introDone(): void {
        this._queueSync();
    }

    stop(): void {
        const running = this._running;
        this._running = null;
        this._intro?.destroy();
        this._intro = null;
        if (this._syncId) {
            GLib.source_remove(this._syncId);
            this._syncId = 0;
        }
        this._signals.disconnectAll();
        this._ungrabShortcuts();
        this._keybindings.restore();

        running?.menu.destroy();
        running?.home.destroy();
        this._panel.restore();
        this._overview.restore();
        this._animations.restore();
        this._cursor.restore();
        running?.shells.destroy();
        for (const win of [...this._parked.keys()]) this._unpark(win);
    }

    // ---- Windows ----

    /**
     * New windows: give them their shell and size once GNOME's open
     * animation is over. Too early breaks things: during window-created
     * Mutter crashes, and during the open animation the app gets stuck mid
     * resize, so the window stays invisible.
     */
    private _watchWindow(win: Meta.Window): void {
        const actor = win.get_compositor_private();
        if (!(actor instanceof Meta.WindowActor)) return; // The focus handler catches it later.
        this._running?.shells.hideUntilFitted(win);
        this._queueSync();
        const id = actor.connect('first-frame', () => {
            actor.disconnect(id);
            this._trackWhenShown(win);
        });
    }

    /**
     * Every app window that shows up, however it was opened. Windows the
     * app didn't open from a launch (e.g. this extension's settings, opened
     * by the shell over D-Bus) come without the token that lets them take
     * the focus, and may have had no actor yet at window-created: give them
     * their shell here, and the focus, so keys go to them and not to home.
     */
    private _onMap(actor: Meta.WindowActor): void {
        const running = this._running;
        const win = actor.get_meta_window();
        if (running && win && isAppWindow(win) && !win.minimized && !running.shells.isTracked(win)) {
            running.shells.hideUntilFitted(win);
            this._trackWhenShown(win);
            Main.activateWindow(win);
        }
        this._queueSync();
    }

    /** The app window in front on this workspace, if any. */
    private _frontWindow(): Meta.Window | null {
        const windows = global.display.sort_windows_by_stacking(this._visibleWindows());
        return windows[windows.length - 1] ?? null;
    }

    private _trackWhenShown(win: Meta.Window): void {
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            const actor = win.get_compositor_private();
            if (!this._running || !(actor instanceof Meta.WindowActor)) return GLib.SOURCE_REMOVE;
            const animating = ['opacity', 'scale-x', 'scale-y', 'translation-y'].some(name =>
                actor.get_transition(name),
            );
            if (animating) {
                const id = actor.connect('transitions-completed', () => {
                    actor.disconnect(id);
                    this._running?.shells.track(win);
                });
            } else {
                this._running.shells.track(win);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    /** App windows the user can currently see on this workspace. */
    private _visibleWindows(): Meta.Window[] {
        const ws = global.workspace_manager.get_active_workspace();
        return ws.list_windows().filter(w => isAppWindow(w) && !w.minimized && !this._parked.has(w));
    }

    /**
     * Out of sight for home. Mutter won't minimize dialogs, and some apps'
     * main window is one (e.g. the Extensions app's preferences): those are
     * "parked" instead, their actor hidden by hand and the focus taken away.
     * Mutter still counts them as shown and may give them the focus on its
     * own; that is refused (see the focus handler). What brings them back is
     * activating them on purpose (Open Apps tile, Back: Main.activateWindow
     * calls the activate() patched here), or an app tile.
     */
    private _minimize(win: Meta.Window): void {
        if (win.can_minimize()) {
            win.minimize();
            return;
        }
        const actor = win.get_compositor_private();
        if (!(actor instanceof Meta.WindowActor) || this._parked.has(win)) return;
        actor.hide();
        this._parked.set(
            win,
            win.connect('unmanaged', () => this._parked.delete(win)),
        );
        (win as ActivatableWindow).activate = (time: number) => {
            this._unpark(win);
            Meta.Window.prototype.activate.call(win, time);
        };
        if (global.display.focus_window === win) global.display.unset_input_focus(global.get_current_time());
    }

    private _unpark(win: Meta.Window): void {
        const id = this._parked.get(win);
        if (id === undefined) return;
        win.disconnect(id);
        this._parked.delete(win);
        delete (win as ActivatableWindow).activate;
        const actor = win.get_compositor_private();
        if (actor instanceof Meta.WindowActor) actor.show();
        this._queueSync();
    }

    /** Take the focus back from a parked window Mutter focused on its own. */
    private _refuseFocus(win: Meta.Window): void {
        // Not from inside Mutter's focus change.
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            if (this._parked.has(win) && global.display.focus_window === win)
                global.display.unset_input_focus(global.get_current_time());
            this._queueSync();
            return GLib.SOURCE_REMOVE;
        });
    }

    private _queueSync(): void {
        if (this._syncId || !this._running) return;
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._syncId = 0;
            const running = this._running;
            if (!running) return GLib.SOURCE_REMOVE;
            // The lock screen needs the top bar.
            if (Main.sessionMode.isLocked) {
                this._panel.setHidden(false);
                return GLib.SOURCE_REMOVE;
            }
            const windows = this._visibleWindows();
            // The launch shell gives way once a window is shown at its size.
            if (windows.some(w => !running.shells.isPending(w))) running.shells.endLaunch();
            const appShown = windows.length > 0 || running.shells.launching;
            this._panel.setHidden(appShown);
            // Don't pull the focus out of a menu or popup that holds a grab;
            // when it closes, the focus moves and this runs again.
            if (global.stage.get_grab_actor() === null) {
                if (!appShown && !running.home.hasFocus()) running.home.focusDefault();
                // An app is in front but the keys still go to the (hidden)
                // home: hand them to the app.
                const front = this._frontWindow();
                if (front && !running.shells.launching && running.home.hasFocus()) Main.activateWindow(front);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // ---- Home ----

    /**
     * Minimize the visible windows and put the keyboard on the tile of the
     * one that was in front.
     */
    private _goHome(): void {
        const running = this._running;
        if (!running) return;
        running.shells.endLaunch();
        const front = global.display.focus_window;
        for (const win of this._visibleWindows()) this._minimize(win);
        if (front && isAppWindow(front)) running.home.focusWindow(front);
        else running.home.focusDefault();
        this._queueSync();
    }

    /**
     * The Home shortcut opens the Home menu (and closes it when it's open).
     * In an app: Home Screen and Close. On home: the session actions GNOME allows
     * (log out, restart and power off ask first, as in GNOME's own menu),
     * and closing every open app.
     */
    private _toggleHomeMenu(): void {
        const running = this._running;
        if (!running || this._intro) return;
        if (running.menu.isOpen) {
            running.menu.close();
            return;
        }
        const front = this._frontWindow();
        const entries: MenuEntry[] = [];
        if (front || running.shells.launching) {
            entries.push({label: _('Home Screen'), icon: 'go-home-symbolic', activate: () => this._goHome()});
            if (front)
                entries.push({
                    label: _('Close'),
                    icon: 'window-close-symbolic',
                    activate: () => front.delete(global.get_current_time()),
                });
        } else {
            const actions = SystemActions.getDefault() as unknown as SessionActions;
            if (actions.canLockScreen)
                entries.push({
                    label: _('Lock'),
                    icon: 'system-lock-screen-symbolic',
                    activate: () => actions.activateLockScreen(),
                });
            if (actions.canLogout)
                entries.push({
                    label: _('Log Out…'),
                    icon: 'system-log-out-symbolic',
                    activate: () => actions.activateLogout(),
                });
            if (actions.canRestart)
                entries.push({
                    label: _('Restart…'),
                    icon: 'system-reboot-symbolic',
                    activate: () => actions.activateRestart(),
                });
            if (actions.canPowerOff)
                entries.push({
                    label: _('Power Off…'),
                    icon: 'system-shutdown-symbolic',
                    activate: () => actions.activatePowerOff(),
                });
            const open = this._openWindows();
            if (open.length > 0) {
                if (entries.length > 0) entries.push(null);
                entries.push({
                    label: _('Close All Apps'),
                    icon: 'edit-clear-all-symbolic',
                    activate: () => {
                        for (const win of open) win.delete(global.get_current_time());
                    },
                });
            }
        }
        if (entries.length > 0) running.menu.open(entries);
    }

    /** Every app window on this workspace, hidden ones included. */
    private _openWindows(): Meta.Window[] {
        return global.workspace_manager.get_active_workspace().list_windows().filter(isAppWindow);
    }

    /** Back from home: bring back the most recently used window, if any. */
    private _resume(): void {
        const ws = global.workspace_manager.get_active_workspace();
        const win = global.display.get_tab_list(Meta.TabList.NORMAL, ws).find(isAppWindow);
        if (win) Main.activateWindow(win);
    }

    /** True when home is showing but the keyboard focus is on nothing. */
    private _focusLost(running: Running): boolean {
        const focus = global.stage.key_focus;
        if (focus !== null && focus !== global.stage) return false;
        return this._visibleWindows().length === 0 && !running.shells.launching;
    }

    private _onCapturedEvent(event: Clutter.Event): boolean {
        const running = this._running;
        if (!running || event.type() !== Clutter.EventType.KEY_PRESS) return Clutter.EVENT_PROPAGATE;
        // Menus and the lock screen hold a grab: leave them alone.
        if (global.stage.get_grab_actor() !== null) return Clutter.EVENT_PROPAGATE;

        const symbol = event.get_key_symbol();
        if (!running.home.hasFocus()) {
            // Something (a notification, a popup) took the focus and left it
            // nowhere. With home showing, this key wakes it back up.
            if (!this._focusLost(running)) return Clutter.EVENT_PROPAGATE;
            running.home.focusDefault();
            if (BACK_KEYS.includes(symbol)) this._resume();
            return Clutter.EVENT_STOP;
        }
        // An app is in front: home is hidden behind it, so the key must not
        // move around the app list. Give the app the focus instead.
        const front = this._frontWindow();
        if (front && !running.shells.launching) {
            Main.activateWindow(front);
            return Clutter.EVENT_STOP;
        }
        // An app is starting (black shell, home hidden): Back cancels it,
        // other keys must not move the focus around the hidden home.
        if (running.shells.launching) {
            if (BACK_KEYS.includes(symbol)) {
                running.shells.endLaunch();
                this._queueSync();
            }
            return Clutter.EVENT_STOP;
        }
        if (BACK_KEYS.includes(symbol)) {
            this._resume();
            return Clutter.EVENT_STOP;
        }
        return running.home.handleKey(symbol) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    // ---- Shortcuts ----

    private _grabShortcuts(): void {
        this._ungrabShortcuts();
        const shortcuts: Record<ShortcutKey, () => void> = {
            'shortcut-home': () => this._toggleHomeMenu(),
        };
        this._keybindings.apply(Object.keys(shortcuts).flatMap(key => this._settings.get_strv(key)));
        let pending: Array<readonly [string, () => void]> = [];
        for (const [key, handler] of Object.entries(shortcuts)) {
            for (const accelerator of this._settings.get_strv(key)) {
                if (accelerator) pending.push([accelerator, handler]);
            }
        }
        // Mutter lets go of the keybindings freed above a moment later, so
        // a key GNOME had bound can't be grabbed right away: try again.
        pending = pending.filter(([accelerator, handler]) => !this._grab(accelerator, handler));
        if (pending.length === 0) return;
        let tries = 0;
        this._regrabId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            pending = pending.filter(([accelerator, handler]) => !this._grab(accelerator, handler));
            if (pending.length > 0 && ++tries < 30) return GLib.SOURCE_CONTINUE;
            for (const [accelerator] of pending) console.warn(`[tvmode] could not grab ${accelerator}`);
            this._regrabId = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    /** True when the accelerator is now TV mode's. */
    private _grab(accelerator: string, handler: () => void): boolean {
        const action = global.display.grab_accelerator(accelerator, Meta.KeyBindingFlags.NONE);
        if (action === Meta.KeyBindingAction.NONE) return false;
        Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), KEY_MODES);
        this._actions.set(action, handler);
        return true;
    }

    private _ungrabShortcuts(): void {
        if (this._regrabId) {
            GLib.source_remove(this._regrabId);
            this._regrabId = 0;
        }
        for (const action of this._actions.keys()) {
            global.display.ungrab_accelerator(action);
            Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), Shell.ActionMode.NONE);
        }
        this._actions.clear();
    }
}
