/**
 * A test app: one GTK window. `--fixed` makes it a small window that can't
 * be resized (so it can't be fullscreen or maximized either). `--x11` only
 * changes the app id: its desktop file runs it on X11 with the title bar
 * drawn by GNOME.
 */
import Gtk from 'gi://Gtk?version=4.0';
import system from 'system';

const fixed = system.programArgs.includes('--fixed');
const x11 = system.programArgs.includes('--x11');
const appId = fixed ? 'tvmode.test.Fixed' : x11 ? 'tvmode.test.X11' : 'tvmode.test.App';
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
    win.present();
});
system.exit(app.run(null));
