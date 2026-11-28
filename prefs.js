/* prefs.js
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 *
 * Settings window: intro text, wallpaper blur and remote shortcuts.
 */
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const SHORTCUTS = [
    {key: 'shortcut-back', title: 'Back', subtitle: 'Close menus and popups, back to the last app from home, Escape in apps'},
    {key: 'shortcut-close', title: 'Close app', subtitle: 'Close the current app window'},
    {key: 'shortcut-home', title: 'Home', subtitle: 'Minimize the open apps and show the home screen'},
    {key: 'shortcut-exit', title: 'Exit TV mode', subtitle: 'Turn TV mode off'},
];

/** A row showing one shortcut, with buttons to change or reset it. */
const ShortcutRow = GObject.registerClass(
class ShortcutRow extends Adw.ActionRow {
    constructor(settings, {key, title, subtitle}) {
        super({title: _(title), subtitle: _(subtitle)});
        this._settings = settings;
        this._key = key;

        this._label = new Gtk.ShortcutLabel({
            disabled_text: _('Disabled'),
            valign: Gtk.Align.CENTER,
        });
        this.add_suffix(this._label);

        const edit = new Gtk.Button({
            icon_name: 'document-edit-symbolic',
            tooltip_text: _('Change shortcut'),
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        edit.connect('clicked', () => this._capture());
        this.add_suffix(edit);
        this.activatable_widget = edit;

        const reset = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: _('Reset to default'),
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        reset.connect('clicked', () => settings.reset(key));
        this.add_suffix(reset);

        const id = settings.connect(`changed::${key}`, () => this._sync());
        this.connect('destroy', () => settings.disconnect(id));
        this._sync();
    }

    _sync() {
        this._label.accelerator = this._settings.get_strv(this._key)[0] ?? '';
    }

    // Ask for a key combination in a small dialog.
    _capture() {
        const dialog = new Adw.AlertDialog({
            heading: this.title,
            body: _('Press the new shortcut.\nEscape cancels, Backspace disables it.'),
        });
        dialog.add_response('cancel', _('Cancel'));

        // Capture phase, so the dialog's own buttons don't eat the keys.
        const controller = new Gtk.EventControllerKey({
            propagation_phase: Gtk.PropagationPhase.CAPTURE,
        });
        controller.connect('key-pressed', (_c, keyval, keycode, state) => {
            const mods = state & Gtk.accelerator_get_default_mod_mask();

            if (!mods && keyval === Gdk.KEY_Escape) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            if (!mods && keyval === Gdk.KEY_BackSpace) {
                this._settings.set_strv(this._key, []);
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            if (!Gtk.accelerator_valid(keyval, mods))
                return Gdk.EVENT_STOP;

            const accel = Gtk.accelerator_name_with_keycode(null, keyval, keycode, mods);
            this._settings.set_strv(this._key, [accel]);
            dialog.close();
            return Gdk.EVENT_STOP;
        });
        dialog.add_controller(controller);
        dialog.present(this.get_root());
    }
});

export default class TvModePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage();

        const introGroup = new Adw.PreferencesGroup({
            title: _('Intro'),
            description: _('Shown on a black screen with the TV logo when TV mode starts.'),
        });
        const introText = new Adw.EntryRow({title: _('Intro text')});
        settings.bind('intro-text', introText, 'text', Gio.SettingsBindFlags.DEFAULT);
        introGroup.add(introText);
        page.add(introGroup);

        const homeGroup = new Adw.PreferencesGroup({title: _('Home screen')});
        const blurRow = new Adw.SpinRow({
            title: _('Wallpaper blur'),
            subtitle: _('Blur radius in pixels, 0 turns it off'),
            adjustment: new Gtk.Adjustment({lower: 0, upper: 100, step_increment: 5, page_increment: 10}),
        });
        settings.bind('wallpaper-blur', blurRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        homeGroup.add(blurRow);
        page.add(homeGroup);

        const group = new Adw.PreferencesGroup({
            title: _('Remote shortcuts'),
            description: _('These keys are taken over from apps only while TV mode is on.'),
        });
        for (const shortcut of SHORTCUTS)
            group.add(new ShortcutRow(settings, shortcut));
        page.add(group);

        window.add(page);
        window.set_default_size(560, 420);
    }
}
