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
 *
 * Windows fade in when they show up or come back, and fade out (with
 * their backdrop) when sent home: fadeIn() and fadeOut().
 */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {centerIn, fillsArea} from '../lib/geometry.js';
import {
    MOTIF_ALL_DECORATIONS,
    MOTIF_NO_DECORATIONS,
    motifHintsCommand,
    xidFromDescription,
} from '../lib/x11.js';
import {isAppWindow} from './apps.js';
import {isMaximized, maximize, unmaximize} from './compat.js';
import {SignalTracker} from './signals.js';

const LAUNCH_TIMEOUT = 20; // seconds of black screen for an app that never shows up
const REVEAL_TIMEOUT = 1500; // ms: show a new window anyway if it never settles
const FADE_TIME = 250; // ms

function fade(actor: Clutter.Actor, opacity: number, onComplete: () => void = () => undefined): void {
    actor.ease({opacity, duration: FADE_TIME, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete});
}

interface Shell {
    readonly backdrop: St.Widget;
    readonly signals: SignalTracker;
    fitId: number;
    /** Already grown once (windows that can't be maximized). */
    grown: boolean;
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
    /** Windows we maximized. */
    private readonly _maximized = new Set<Meta.Window>();
    /** X11 windows we took the title bar from -> their 'unmanaged' handler. */
    private readonly _undecorated = new Map<Meta.Window, number>();
    /** Window being moved/resized by the user. */
    private _grabbed: Meta.Window | null = null;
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
        this._signals.add(
            display,
            display.connect('grab-op-begin', (_d, win) => {
                this._grabbed = win;
            }),
        );
        this._signals.add(
            display,
            display.connect('grab-op-end', (_d, win) => {
                this._grabbed = null;
                this._queueFit(win);
            }),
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
            this._launch = new St.Widget({style_class: 'tvmode-window-shell', reactive: true, opacity: 0});
            global.window_group.insert_child_above(this._launch, Main.layoutManager._backgroundGroup);
            const monitor = Main.layoutManager.primaryMonitor;
            if (monitor) {
                this._launch.set_position(monitor.x, monitor.y);
                this._launch.set_size(monitor.width, monitor.height);
            }
            fade(this._launch, 255);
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
        const launch = this._launch;
        this._launch = null;
        if (launch) fade(launch, 0, () => launch.destroy());
    }

    /**
     * Title bars Mutter draws itself (X11 apps that don't draw their own,
     * e.g. through XWayland) have no API to turn off, so the window's Motif
     * hints are set to "no decorations" with xprop, like the app itself
     * could. Wayland apps always draw their own title bars, which follow the
     * no-buttons layout instead (WindowButtonsHider).
     */
    private _undecorate(win: Meta.Window): void {
        if (
            !isAppWindow(win) ||
            !win.decorated ||
            this._undecorated.has(win) ||
            win.get_client_type() !== Meta.WindowClientType.X11
        )
            return;
        if (this._setMotifHints(win, MOTIF_NO_DECORATIONS)) {
            const id = win.connect('unmanaged', () => this._undecorated.delete(win));
            this._undecorated.set(win, id);
        }
    }

    private _setMotifHints(win: Meta.Window, hints: string): boolean {
        const xid = xidFromDescription(win.get_description());
        if (!xid) return false;
        try {
            Gio.Subprocess.new(
                motifHintsCommand(xid, hints),
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
            );
            return true;
        } catch (e) {
            console.warn(`[tvmode] could not remove title bar (is xprop installed?): ${String(e)}`);
            return false;
        }
    }

    /** A new app window: no Mutter title bar, and invisible until fitted. */
    hideUntilFitted(win: Meta.Window): void {
        this._undecorate(win);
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
        if (actor) fade(actor, 255);
        this._onChange();
    }

    /** The window's actor and its backdrop, the ones that fade. */
    private _fadeActors(win: Meta.Window): Clutter.Actor[] {
        const actor = windowActor(win);
        if (!actor) return [];
        const backdrop = this._shells.get(win)?.backdrop;
        return backdrop ? [actor, backdrop] : [actor];
    }

    /**
     * Fade in a window that just came back (unminimized, unparked), or one
     * fading out (fadeOut), from where it is.
     */
    fadeIn(win: Meta.Window): void {
        if (this._pending.has(win)) return; // _reveal() shows it once fitted
        for (const actor of this._fadeActors(win)) {
            if (!actor.get_transition('opacity')) actor.opacity = 0;
            fade(actor, 255);
        }
    }

    /**
     * Fade out a window and its backdrop, then call `onDone` (which hides
     * the window) and make them opaque again for when it comes back. A
     * fadeIn() meanwhile cancels it: `onDone` is not called.
     */
    fadeOut(win: Meta.Window, onDone: () => void): void {
        const actors = this._fadeActors(win);
        const [first, ...rest] = actors;
        if (!first || this._pending.has(win)) {
            onDone();
            return;
        }
        for (const actor of rest) fade(actor, 0);
        fade(first, 0, () => {
            onDone();
            for (const actor of actors) actor.opacity = 255;
        });
    }

    /** Give a (shown) app window its shell and its size. Safe to call again. */
    track(win: Meta.Window): void {
        const actor = windowActor(win);
        if (!actor || !isAppWindow(win)) return;
        this._undecorate(win);
        if (!this._shells.has(win)) this._addShell(win, actor);
        this._fitAndReveal(win);
    }

    private _fitAndReveal(win: Meta.Window): void {
        if (this._fit(win)) this._reveal(win);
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
        this._shells.set(win, {backdrop, signals, fitId: 0, grown: false});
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
        this._maximized.delete(win);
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

    /** Returns true once the window is at its final size and place. */
    private _fit(win: Meta.Window): boolean {
        const shell = this._shells.get(win);
        if (!shell || win.minimized || win === this._grabbed) return false;
        if (win.is_fullscreen()) return true;

        const area = win.get_work_area_current_monitor();
        const frame = win.get_frame_rect();

        if (win.can_maximize()) {
            if (!isMaximized(win)) {
                maximize(win);
                this._maximized.add(win);
                return false; // settles on the size-changed that follows
            }
            return fillsArea(area, frame);
        }

        // Can't be maximized: as big as it allows, centered on the work area.
        if (win.resizeable && (frame.width < area.width || frame.height < area.height) && !shell.grown) {
            // Mutter keeps it within the app's max size; the size-changed
            // that follows centers it.
            shell.grown = true;
            win.move_resize_frame(
                true,
                area.x,
                area.y,
                Math.max(frame.width, area.width),
                Math.max(frame.height, area.height),
            );
            return false; // settles on the size-changed that follows
        }
        const {x, y} = centerIn(area, frame);
        if (frame.x === x && frame.y === y) return true;
        win.move_frame(true, x, y);
        return false;
    }

    destroy(): void {
        this._signals.disconnectAll();
        this._onChange = () => undefined;
        this.endLaunch();
        for (const win of [...this._pending.keys()]) this._reveal(win);
        for (const [win, id] of this._undecorated) {
            win.disconnect(id);
            this._setMotifHints(win, MOTIF_ALL_DECORATIONS);
        }
        this._undecorated.clear();
        for (const win of [...this._shells.keys()]) {
            if (this._maximized.has(win) && isMaximized(win)) unmaximize(win);
            this._removeShell(win);
        }
    }
}
