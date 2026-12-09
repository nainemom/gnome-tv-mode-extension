import Meta from 'gi://Meta';

/**
 * Dialogs with no parent window are an app's main window in all but name:
 * GNOME's Extensions app shows extension preferences that way (a modal
 * dialog whose parent is the shell, not a window).
 */
const APP_WINDOW_TYPES: readonly Meta.WindowType[] = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
];

/** Regular app windows (no child dialogs, popups, or skip-taskbar windows). */
export function isAppWindow(win: Meta.Window): boolean {
    return APP_WINDOW_TYPES.includes(win.get_window_type()) && !win.get_transient_for() && !win.skip_taskbar;
}
