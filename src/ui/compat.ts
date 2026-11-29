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

/** Meta.CursorTracker's lookup before GNOME 47 (mutter 46). */
interface CursorTrackerStaticBefore47 {
    get_for_display(display: Meta.Display): Meta.CursorTracker;
}

/**
 * The pointer's cursor tracker. GNOME 47 moved it to
 * Meta.Backend.get_cursor_tracker(); before that it was
 * Meta.CursorTracker.get_for_display().
 */
export function cursorTracker(): Meta.CursorTracker {
    const backend = global.backend as Partial<Meta.Backend>;
    if (typeof backend.get_cursor_tracker === 'function') return backend.get_cursor_tracker();
    return (Meta.CursorTracker as unknown as CursorTrackerStaticBefore47).get_for_display(global.display);
}

/** Meta.CursorTracker's visibility API before GNOME 48. */
interface CursorTrackerBefore48 {
    set_pointer_visible(visible: boolean): void;
}

/**
 * Hide or show the mouse pointer. GNOME 48 replaced
 * set_pointer_visible() with inhibit/uninhibit_cursor_visibility().
 */
export function setPointerHidden(tracker: Meta.CursorTracker, hidden: boolean): void {
    if (typeof tracker.inhibit_cursor_visibility === 'function') {
        if (hidden) tracker.inhibit_cursor_visibility();
        else tracker.uninhibit_cursor_visibility();
    } else {
        (tracker as unknown as CursorTrackerBefore48).set_pointer_visible(!hidden);
    }
}
