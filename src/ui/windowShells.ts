/**
 * Every app window gets its own "shell": a black backdrop over its whole
 * monitor, stacked right below the window, so the app is all you see.
 * Launching an app from home shows a black shell right away (startLaunch),
 * and new windows stay invisible until they are at their opening size, so
 * the app appears already in place instead of jumping into it.
 *
 * A window opens fullscreen. One that can't be fullscreen opens however
 * it likes, as in plain GNOME. This happens once, when the window opens:
 * after that the user decides, and a window they unfullscreen, resize or
 * move stays that way. Title bars and window buttons are the window
 * manager's and the app's business.
 * Undone by destroy(): backdrops go and windows TV mode made fullscreen
 * are given their size back.
 */
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {fillsArea} from '../lib/geometry.js';
import {isAppWindow} from './apps.js';
import {SignalTracker} from './signals.js';

const LAUNCH_TIMEOUT = 20; // seconds of black screen for an app that never shows up
const REVEAL_TIMEOUT = 1500; // ms: show a new window anyway if it never settles

interface Shell {
    readonly backdrop: St.Widget;
    readonly signals: SignalTracker;
    fitId: number;
    /** Fullscreen already asked for. */
    requested: boolean;
    /** Reached its opening size once: from then on it's the user's. */
    fitted: boolean;
}

interface Pending {
    timeoutId: number;
    readonly unmanagedId: number;
}

function windowActor(win: Meta.Window): Meta.WindowActor | null {
    const actor = win.get_compositor_private();
    return actor instanceof Meta.WindowActor ? actor : null;
}

export class WindowShells {
    /** Called when a launch ended, or a window got revealed. */
    private _onChange: () => void;
    /** Black shell shown while an app starts. */
    private _launch: St.Widget | null = null;
    private _launchTimeoutId = 0;
    private readonly _pending = new Map<Meta.Window, Pending>();
    private readonly _shells = new Map<Meta.Window, Shell>();
    /** Windows we made fullscreen. */
    private readonly _fullscreened = new Set<Meta.Window>();
    private readonly _signals = new SignalTracker();

    constructor(onChange: () => void) {
        this._onChange = onChange;
        const display = global.display;

        // Mutter restacks window actors on its own; keep each backdrop
        // right below its window.
        this._signals.add(
            display,
            display.connect('restacked', () => this._restack()),
        );
        // Also when the top bar hides or shows (its strut comes and goes).
        this._signals.add(
            display,
            display.connect('workareas-changed', () => {
                for (const win of this._shells.keys()) this._queueFit(win);
            }),
        );
        this._signals.add(
            Main.layoutManager,
            Main.layoutManager.connect('monitors-changed', () => {
                for (const win of this._shells.keys()) {
                    this._syncBackdrop(win);
                    this._queueFit(win);
                }
            }),
        );
    }

    get launching(): boolean {
        return this._launch !== null;
    }

    /**
     * Black over the primary monitor (where home is), right above the
     * wallpaper and home and below every window, until the app shows up.
     */
    startLaunch(): void {
        if (!this._launch) {
            this._launch = new St.Widget({style_class: 'tvmode-window-shell', reactive: true});
            global.window_group.insert_child_above(this._launch, Main.layoutManager._backgroundGroup);
            const monitor = Main.layoutManager.primaryMonitor;
            if (monitor) {
                this._launch.set_position(monitor.x, monitor.y);
                this._launch.set_size(monitor.width, monitor.height);
            }
        }
        if (this._launchTimeoutId) GLib.source_remove(this._launchTimeoutId);
        this._launchTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, LAUNCH_TIMEOUT, () => {
            this._launchTimeoutId = 0;
            this.endLaunch();
            this._onChange();
            return GLib.SOURCE_REMOVE;
        });
    }

    endLaunch(): void {
        if (this._launchTimeoutId) GLib.source_remove(this._launchTimeoutId);
        this._launchTimeoutId = 0;
        this._launch?.destroy();
        this._launch = null;
    }

    /** A new app window: invisible until fitted. */
    hideUntilFitted(win: Meta.Window): void {
        const actor = windowActor(win);
        if (!actor || !isAppWindow(win) || this._pending.has(win)) return;
        actor.opacity = 0;
        const timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REVEAL_TIMEOUT, () => {
            const pending = this._pending.get(win);
            if (pending) pending.timeoutId = 0;
            this._reveal(win);
            return GLib.SOURCE_REMOVE;
        });
        const unmanagedId = win.connect('unmanaged', () => this._reveal(win));
        this._pending.set(win, {timeoutId, unmanagedId});
    }

    isPending(win: Meta.Window): boolean {
        return this._pending.has(win);
    }

    /** True once a window has its shell (see track). */
    isTracked(win: Meta.Window): boolean {
        return this._shells.has(win);
    }

    private _reveal(win: Meta.Window): void {
        const pending = this._pending.get(win);
        if (!pending) return;
        if (pending.timeoutId) GLib.source_remove(pending.timeoutId);
        win.disconnect(pending.unmanagedId);
        this._pending.delete(win);
        const actor = windowActor(win);
        if (actor) actor.opacity = 255;
        this._onChange();
    }

    /** Give a (shown) app window its shell and its size. Safe to call again. */
    track(win: Meta.Window): void {
        const actor = windowActor(win);
        if (!actor || !isAppWindow(win)) return;
        if (!this._shells.has(win)) this._addShell(win, actor);
        this._fitAndReveal(win);
    }

    private _fitAndReveal(win: Meta.Window): void {
        const shell = this._shells.get(win);
        if (!shell) return;
        if (shell.fitted || this._fit(win, shell)) {
            shell.fitted = true;
            this._reveal(win);
        }
    }

    private _addShell(win: Meta.Window, actor: Meta.WindowActor): void {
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

        const signals = new SignalTracker();
        this._shells.set(win, {backdrop, signals, fitId: 0, requested: false, fitted: false});
        signals.add(
            win,
            win.connect('size-changed', () => this._queueFit(win)),
        );
        signals.add(
            win,
            win.connect('position-changed', () => this._queueFit(win)),
        );
        signals.add(
            win,
            win.connect('notify::monitor', () => this._syncBackdrop(win)),
        );
        // A web app's id can arrive after its window does.
        signals.add(
            win,
            win.connect('notify::wm-class', () => this._queueFit(win)),
        );
        signals.add(
            win,
            win.connect('unmanaged', () => this._removeShell(win)),
        );
        this._syncBackdrop(win);
    }

    private _removeShell(win: Meta.Window): void {
        const shell = this._shells.get(win);
        if (!shell) return;
        if (shell.fitId) GLib.source_remove(shell.fitId);
        shell.signals.disconnectAll();
        shell.backdrop.destroy();
        this._shells.delete(win);
        this._fullscreened.delete(win);
    }

    private _syncBackdrop(win: Meta.Window): void {
        const shell = this._shells.get(win);
        const monitor = win.get_monitor();
        if (!shell || monitor < 0) return;
        const geometry = global.display.get_monitor_geometry(monitor);
        shell.backdrop.set_position(geometry.x, geometry.y);
        shell.backdrop.set_size(geometry.width, geometry.height);
    }

    private _restack(): void {
        if (this._launch)
            global.window_group.set_child_above_sibling(this._launch, Main.layoutManager._backgroundGroup);
        for (const [win, {backdrop}] of this._shells) {
            const actor = windowActor(win);
            if (actor && actor.get_parent() === backdrop.get_parent())
                global.window_group.set_child_below_sibling(backdrop, actor);
        }
    }

    /**
     * Fitting from inside a size/position signal would re-enter Mutter's
     * move/resize code: do it once things settle.
     */
    private _queueFit(win: Meta.Window): void {
        const shell = this._shells.get(win);
        if (!shell || shell.fitId) return;
        shell.fitId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            shell.fitId = 0;
            this._fitAndReveal(win);
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Returns true once the window is at its opening size. */
    private _fit(win: Meta.Window, shell: Shell): boolean {
        if (win.minimized) return false;

        // Mutter only fullscreens windows that can be resized; the others
        // open however they like. A window that made itself fullscreen (a
        // game, a video) is left that way.
        if (!shell.requested) {
            shell.requested = true;
            if (!win.is_fullscreen() && win.resizeable) {
                win.make_fullscreen();
                if (win.is_fullscreen()) this._fullscreened.add(win);
            }
        }

        // Settled once a fullscreen window fills its monitor.
        if (!win.is_fullscreen()) return true;
        const monitor = win.get_monitor();
        return monitor < 0 || fillsArea(global.display.get_monitor_geometry(monitor), win.get_frame_rect());
    }

    destroy(): void {
        this._signals.disconnectAll();
        this._onChange = () => undefined;
        this.endLaunch();
        for (const win of [...this._pending.keys()]) this._reveal(win);
        for (const win of [...this._shells.keys()]) {
            if (this._fullscreened.has(win) && win.is_fullscreen()) win.unmake_fullscreen();
            this._removeShell(win);
        }
    }
}
