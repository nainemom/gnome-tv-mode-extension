/**
 * Web apps from a Chromium-based browser run in windows the browser draws in
 * full, title bar included: no startup flag takes that bar away and GNOME
 * can't from outside. The browser drops it in fullscreen only, so TV mode
 * makes those windows fullscreen.
 *
 * Two kinds, told apart by the window's app id (what the browser writes as
 * StartupWMClass in the app's desktop file):
 *  - installed web apps (Chrome's "Install app", PWAs): the app's id, 32
 *    letters a to p. Wayland `chrome-<id>-Default`, X11 instance `crx_<id>`.
 *  - sites opened as apps (`--app=URL`, what web app managers like Web App
 *    Hub create): the site's host and path, `/` turned into `_`.
 *    Wayland `brave-google.com__-Default`, X11 instance `google.com__`.
 */
const BROWSER = '(?:chrome|chromium|google-chrome|brave|msedge|vivaldi)';
/** A PWA's id, or a site's host_path (always has "__": host, "_", path starting with "/"). */
const APP_NAME = '(?:[a-p]{32}|\\S*__\\S*)';
const WAYLAND_WEB_APP = new RegExp(`^${BROWSER}-${APP_NAME}-.+$`);
const X11_PWA = /^crx_[a-p]{32}$/;
/** host (with a dot) + "_" + path. */
const X11_SITE_APP = /^(?:[a-z0-9-]+\.)+[a-z0-9-]+__\S*$/i;

/**
 * True for the app id / window class or instance of a browser web app.
 * Check both of a window's (Meta.Window get_wm_class and
 * get_wm_class_instance): Chromium puts it in the instance on X11.
 */
export function isWebAppId(id: string | null | undefined): boolean {
    return !!id && (WAYLAND_WEB_APP.test(id) || X11_PWA.test(id) || X11_SITE_APP.test(id));
}
