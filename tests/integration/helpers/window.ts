/**
 * A test app: one GTK window. `--fixed` makes it a small window that can't
 * be resized (so it can't be maximized either). `--x11` only changes the app
 * id: its desktop file runs it on X11 with the title bar drawn by GNOME.
 * `--web-app` gives the window the Wayland app id of a Chrome web app.
 */
import GdkWayland from 'gi://GdkWayland?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import system from 'system';

const fixed = system.programArgs.includes('--fixed');
const x11 = system.programArgs.includes('--x11');
const webApp = system.programArgs.includes('--web-app');
const appId = fixed
    ? 'tvmode.test.Fixed'
    : x11
      ? 'tvmode.test.X11'
      : webApp
        ? 'tvmode.test.WebApp'
        : 'tvmode.test.App';
/** What Chrome gives an installed web app's windows (see src/lib/webApps.ts). */
const WEB_APP_ID = 'chrome-agimnkijcaahngcdmfeangaknmldooml-Default';
const app = new Gtk.Application({application_id: appId});
app.connect('activate', () => {
    const win = new Gtk.ApplicationWindow({
        application: app,
        title: fixed ? 'Fixed size' : 'TV test window',
        default_width: 320,
        default_height: 240,
        resizable: !fixed,
    });
    win.set_child(new Gtk.Label({label: 'TV mode test'}));
    if (webApp) {
        // After GTK has set its own (from the application id) on mapping.
        win.connect('map', () => {
            const surface = win.get_surface();
            if (surface instanceof GdkWayland.WaylandToplevel) surface.set_application_id(WEB_APP_ID);
        });
    }
    win.present();
});
system.exit(app.run(null));
