/* extension.ts
 *
 * SPDX-License-Identifier: MIT
 *
 * TV Mode
 *  - Every app window is forced to its biggest size (maximized, or as big
 *    as it allows and centered) on its own black backdrop. The top bar
 *    is hidden while an app is on screen and comes back on home.
 *  - Home screen: rows of app tiles drawn on the desktop, right above the
 *    wallpaper and below all windows. You see it whenever no window covers
 *    it (all closed or minimized), just like desktop icons (ui/home.ts).
 *  - Remote-style shortcuts, editable in the extension's settings:
 *    Hide app (the remote's Menu button) and Close app (its Home button).
 *  - No overview: the Activities button, Super key, hot corner and
 *    gestures are all turned off. There is only home and the app in front.
 *
 * Windows are never hidden and input is never grabbed: going home just
 * minimizes the windows, and picking a tile brings its app back.
 */
import Clutter from 'gi://Clutter';
import type Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';
import {gettext as _, Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {formatAccelerator} from './lib/accelerator.js';
import {TvIntro} from './ui/intro.js';
import {type ShortcutKey, TvMode} from './ui/tvMode.js';

// Shortcuts listed in the quick settings menu, in the same order as prefs.
const MENU_SHORTCUTS: ReadonlyArray<readonly [ShortcutKey, string]> = [
    ['shortcut-home', 'Hide app'],
    ['shortcut-close', 'Close app'],
];

class TvModeToggle extends QuickMenuToggle {
    static {
        GObject.registerClass(this);
    }

    private readonly _settings: Gio.Settings;
    /** Read-only list of the current shortcuts. */
    private readonly _shortcutLabels = new Map<ShortcutKey, St.Label>();

    constructor(extension: Extension, settings: Gio.Settings) {
        super({
            title: _('TV Mode'),
            iconName: 'video-display-symbolic',
            toggleMode: true,
        });

        this._settings = settings;
        this.menu.setHeader('video-display-symbolic', _('TV Mode'), _('Remote shortcuts'));

        const shortcuts = new PopupMenu.PopupMenuSection();
        for (const [key, title] of MENU_SHORTCUTS) {
            const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
            item.add_child(
                new St.Label({
                    text: _(title),
                    x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER,
                }),
            );
            const value = new St.Label({
                style_class: 'tvmode-menu-shortcut',
                y_align: Clutter.ActorAlign.CENTER,
            });
            item.add_child(value);
            this._shortcutLabels.set(key, value);
            shortcuts.addMenuItem(item);
        }
        this.menu.addMenuItem(shortcuts);
        this._syncShortcuts();
        const settingsId = this._settings.connect('changed', () => this._syncShortcuts());

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const prefs = this.menu.addAction(_('TV Mode Settings'), () => {
            Main.panel.closeQuickSettings();
            extension.openPreferences();
        });
        prefs.visible = Main.sessionMode.allowSettings;

        this.connect('destroy', () => this._settings.disconnect(settingsId));
    }

    private _syncShortcuts(): void {
        for (const [key, label] of this._shortcutLabels)
            label.text = formatAccelerator(this._settings.get_strv(key)[0], _('Disabled'));
    }
}

class TvModeIndicator extends SystemIndicator {
    static {
        GObject.registerClass(this);
    }

    readonly toggle: TvModeToggle;

    constructor(extension: Extension, settings: Gio.Settings) {
        super();

        const indicator = this._addIndicator();
        indicator.icon_name = 'video-display-symbolic';

        this.toggle = new TvModeToggle(extension, settings);
        this.toggle.bind_property('checked', indicator, 'visible', GObject.BindingFlags.SYNC_CREATE);
        this.quickSettingsItems.push(this.toggle);
    }
}

export default class TvModeExtension extends Extension {
    private _indicator: TvModeIndicator | null = null;
    private _settings: Gio.Settings | null = null;
    private _tvMode: TvMode | null = null;
    private _bootIntro: TvIntro | null = null;
    private _checkedId = 0;
    private _startupIds: number[] = [];
    private _restoreOverview = false;

    override enable(): void {
        const settings = this.getSettings();
        const indicator = new TvModeIndicator(this, settings);
        this._settings = settings;
        this._indicator = indicator;
        Main.panel.statusArea.quickSettings?.addExternalIndicator(indicator);

        this._checkedId = indicator.toggle.connect('notify::checked', () => {
            // Remember the on/off state across logins. Turning the toggle
            // off keeps TV mode off until it is turned on again; a fresh
            // install starts on (schema default).
            settings.set_boolean('active', indicator.toggle.checked);
            this._sync();
        });
        const restore = (): void => {
            indicator.toggle.checked = settings.get_boolean('active');
        };
        if (Main.layoutManager._startingUp) {
            // At login GNOME zooms into the overview (~2s) before it is
            // "started". Waiting for that showed the normal shell first.
            // Instead: skip the overview animation (GNOME then just fades
            // the UI in, 0.5s) and turn on as soon as the screen is set up,
            // right before that fade, so TV mode is the first thing shown.
            if (settings.get_boolean('active')) {
                if (Main.sessionMode.hasOverview) {
                    Main.sessionMode.hasOverview = false;
                    this._restoreOverview = true;
                }
                // Black screen right now, before GNOME draws anything. It
                // stays until GNOME has fully started, then fades out.
                if (!Main.sessionMode.isLocked) {
                    this._bootIntro = new TvIntro(settings.get_string('intro-text'), () => {
                        this._bootIntro = null;
                        this._tvMode?.introDone();
                    });
                    this._bootIntro.play();
                }
            }
            // Since GNOME 50 startup is async and extensions may be enabled
            // after 'startup-prepared' already went by: then TV mode turns
            // on at 'startup-complete' instead, still under the intro.
            this._startupIds = [
                Main.layoutManager.connect('startup-prepared', restore),
                Main.layoutManager.connect('startup-complete', () => {
                    restore();
                    this._endStartup();
                }),
            ];
        } else {
            restore();
        }
    }

    private _endStartup(): void {
        for (const id of this._startupIds) Main.layoutManager.disconnect(id);
        this._startupIds = [];
        if (this._restoreOverview) {
            Main.sessionMode.hasOverview = true;
            this._restoreOverview = false;
        }
    }

    override disable(): void {
        // metadata.json lists the 'unlock-dialog' session mode, so GNOME keeps
        // the extension enabled while the screen is locked and disable() is not
        // called on lock. That keeps the apps at their TV size and home in place:
        // unlocking goes straight back to the TV screen instead of tearing TV mode
        // down on lock (windows restored, top bar back, intro replayed). On the
        // lock screen itself TV mode stays out of the way: shortcuts are off and
        // the top bar is shown (ui/tvMode.ts).
        this._endStartup();
        this._bootIntro?.destroy();
        this._bootIntro = null;
        this._stopTvMode();
        if (this._indicator) {
            this._indicator.toggle.disconnect(this._checkedId);
            for (const item of this._indicator.quickSettingsItems) item.destroy();
            this._indicator.destroy();
        }
        this._checkedId = 0;
        this._indicator = null;
        this._settings = null;
    }

    private _sync(): void {
        const checked = this._indicator?.toggle.checked ?? false;
        if (checked && !this._tvMode && this._settings) {
            this._tvMode = new TvMode(this._settings);
            // The login intro is already up: don't show a second one.
            this._tvMode.start(!this._bootIntro);
        } else if (!checked) {
            this._stopTvMode();
        }
    }

    private _stopTvMode(): void {
        // Clear first: stop() can trigger signals that ask to exit again.
        const tvMode = this._tvMode;
        this._tvMode = null;
        tvMode?.stop();
    }
}
