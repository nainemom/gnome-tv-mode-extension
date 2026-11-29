/**
 * TV mode itself: the home screen, window shells and shell tweaks, plus
 * the remote shortcuts. start() turns everything on, stop() undoes it all.
 */
import Clutter from 'gi://Clutter';
import type Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isAppWindow} from './apps.js';
import {defaultSeat} from './compat.js';
import {TvHome} from './home.js';
import {TvIntro} from './intro.js';
import {SignalTracker} from './signals.js';
import {OverviewBlocker, PanelTweaks, WindowAnimationBlocker, WindowButtonsHider} from './tweaks.js';
import {WindowShells} from './windowShells.js';

// Shortcuts work in normal mode and while a menu is open,
// never on the lock screen.
const KEY_MODES = Shell.ActionMode.NORMAL | Shell.ActionMode.POPUP;

const BACK_KEYS: readonly number[] = [Clutter.KEY_Escape, Clutter.KEY_BackSpace];

/** The setting keys of the remote shortcuts. */
export type ShortcutKey = 'shortcut-back' | 'shortcut-close' | 'shortcut-home' | 'shortcut-exit';

/** Everything that only exists while TV mode runs. */
interface Running {
    readonly home: TvHome;
    readonly shells: WindowShells;
    readonly keyboard: Clutter.VirtualInputDevice;
}

export class TvMode {
    private readonly _settings: Gio.Settings;
    private readonly _onExitRequest: () => void;
    private readonly _panel = new PanelTweaks();
    private readonly _overview = new OverviewBlocker();
    private readonly _animations = new WindowAnimationBlocker();
    private readonly _windowButtons: WindowButtonsHider;
    /** Accelerator action -> handler. */
    private readonly _actions = new Map<number, () => void>();
    private readonly _signals = new SignalTracker();
    private _running: Running | null = null;
    private _intro: TvIntro | null = null;
    private _syncId = 0;

    constructor(settings: Gio.Settings, onExitRequest: () => void) {
        this._settings = settings;
        this._onExitRequest = onExitRequest;
        this._windowButtons = new WindowButtonsHider(settings);
    }

    start(showIntro = true): void {
        this._panel.apply();
        this._overview.apply();
        this._animations.apply();
        this._windowButtons.apply();
        const shells = new WindowShells(() => this._queueSync());
        const home = new TvHome(this._settings, () => {
            shells.startLaunch();
            this._queueSync();
        });
        // Back works by sending Escape, which closes shell menus and popups,
        // leaves home, and means "back" to most apps.
        const keyboard = defaultSeat().create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._running = {home, shells, keyboard};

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
                if (win) this._trackWhenShown(win);
                this._queueSync();
            }),
        );

        // Windows coming and going: hide or show the top bar, and when the
        // last window goes away, put the keyboard on home.
        this._signals.add(wm, wm.connect('map', queueSync));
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

        running?.home.destroy();
        this._panel.restore();
        this._overview.restore();
        this._animations.restore();
        this._windowButtons.restore();
        running?.shells.destroy();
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
        return ws.list_windows().filter(w => isAppWindow(w) && !w.minimized);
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
            if (!appShown && global.stage.get_grab_actor() === null && !running.home.hasFocus())
                running.home.focusDefault();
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
        for (const win of this._visibleWindows()) win.minimize();
        if (front && isAppWindow(front)) running.home.focusWindow(front);
        else running.home.focusDefault();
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
            'shortcut-back': () => this._back(),
            'shortcut-close': () => this._closeCurrentWindow(),
            'shortcut-home': () => this._goHome(),
            'shortcut-exit': () => this._onExitRequest(),
        };
        for (const [key, handler] of Object.entries(shortcuts)) {
            for (const accelerator of this._settings.get_strv(key)) this._grab(accelerator, handler);
        }
    }

    private _grab(accelerator: string, handler: () => void): void {
        if (!accelerator) return;
        const action = global.display.grab_accelerator(accelerator, Meta.KeyBindingFlags.NONE);
        if (action === Meta.KeyBindingAction.NONE) {
            console.warn(`[tvmode] could not grab ${accelerator}`);
            return;
        }
        Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), KEY_MODES);
        this._actions.set(action, handler);
    }

    private _ungrabShortcuts(): void {
        for (const action of this._actions.keys()) {
            global.display.ungrab_accelerator(action);
            Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), Shell.ActionMode.NONE);
        }
        this._actions.clear();
    }

    private _back(): void {
        const keyboard = this._running?.keyboard;
        if (!keyboard) return;
        const time = GLib.get_monotonic_time();
        keyboard.notify_keyval(time, Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(time, Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
    }

    private _closeCurrentWindow(): void {
        const win = global.display.focus_window;
        if (win && isAppWindow(win)) win.delete(global.get_current_time());
    }
}
