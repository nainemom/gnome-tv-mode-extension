/**
 * Web apps installed from a Chromium-based browser (Chrome's "Install app",
 * a PWA) run in windows the browser draws in full, title bar included: no
 * startup flag takes that bar away and GNOME can't from outside. The browser
 * drops it in fullscreen only, so TV mode makes those windows fullscreen.
 *
 * They are told apart by their window's app id: on Wayland
 * `<browser>-<app id>-<profile>` (e.g. chrome-<32 letters>-Default, the
 * StartupWMClass the browser writes in the web app's desktop file), on X11
 * the WM_CLASS `crx_<app id>`. Extension/app ids are 32 letters a to p.
 */
const WAYLAND_WEB_APP = /^(?:chrome|chromium|google-chrome|brave|msedge|vivaldi)-[a-p]{32}-./;
const X11_WEB_APP = /^crx_[a-p]{32}$/;

/** True for the window class / app id of a browser-installed web app. */
export function isWebAppId(wmClass: string | null | undefined): boolean {
    return !!wmClass && (WAYLAND_WEB_APP.test(wmClass) || X11_WEB_APP.test(wmClass));
}
