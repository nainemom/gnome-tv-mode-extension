/**
 * A test app: one GTK window. `--fixed` makes it a small window that can't
 * be resized (so it can't be maximized either).
 */
import Gtk from 'gi://Gtk?version=4.0';
import system from 'system';

const fixed = system.programArgs.includes('--fixed');
const app = new Gtk.Application({application_id: fixed ? 'tvmode.test.Fixed' : 'tvmode.test.App'});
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
