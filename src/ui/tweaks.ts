/**
 * Changes TV mode makes to GNOME Shell itself. Each has apply() and
 * restore(), which puts everything back.
 */
import type Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import type Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {withoutAccelerators} from '../lib/accelerator.js';
import {cursorTracker, setPointerHidden} from './compat.js';

/**
 * Bigger top bar with the clock at the left end and no Activities
 * (workspace indicator) button. It keeps no band of the screen free for
 * itself (no strut), so maximized apps always get the whole screen, even
 * the ones that open maximized on their own. While an app is on screen the
 * top bar is hidden (setHidden).
 */
export class PanelTweaks {
    private _sessionId = 0;
    private _clockParent: Clutter.Actor | null = null;
    private _clockIndex = -1;

    apply(): void {
        Main.panel.add_style_class_name('tvmode-panel');
        this._trackPanelBox(false);
        this._sync();
        // The panel puts the clock back and re-shows its buttons on session
        // mode changes (e.g. lock screen).
        this._sessionId = Main.sessionMode.connect('updated', () => this._sync());
    }

    private _sync(): void {
        Main.panel.statusArea.activities?.container.hide();
        this._moveClock();
    }

    private _moveClock(): void {
        if (Main.sessionMode.isLocked) return;
        const clock = Main.panel.statusArea.dateMenu?.container;
        const parent = clock?.get_parent();
        if (!clock || !parent || parent === Main.panel._leftBox) return;
        if (!this._clockParent) {
            this._clockParent = parent;
            this._clockIndex = parent.get_children().indexOf(clock);
        }
        parent.remove_child(clock);
        Main.panel._leftBox.insert_child_at_index(clock, 0);
    }

    /**
     * Re-track the top bar's box as chrome with or without a strut; with
     * one it's how GNOME's layout manager tracks it.
     */
    private _trackPanelBox(affectsStruts: boolean): void {
        const box = Main.layoutManager.panelBox;
        Main.layoutManager.untrackChrome(box);
        Main.layoutManager.trackChrome(box, {affectsStruts, trackFullscreen: true});
    }

    setHidden(hidden: boolean): void {
        Main.layoutManager.panelBox.visible = !hidden;
    }

    restore(): void {
        this.setHidden(false);
        this._trackPanelBox(true);
        if (this._sessionId) Main.sessionMode.disconnect(this._sessionId);
        this._sessionId = 0;
        Main.panel.remove_style_class_name('tvmode-panel');
        Main.panel.statusArea.activities?.container.show();
        const clock = Main.panel.statusArea.dateMenu?.container;
        if (clock && this._clockParent && clock.get_parent() === Main.panel._leftBox) {
            Main.panel._leftBox.remove_child(clock);
            this._clockParent.insert_child_at_index(clock, this._clockIndex);
        }
        this._clockParent = null;
    }
}

/** Shadows `name` on `obj` with `value`; unshadow() deletes it again. */
function shadow<T extends object, K extends keyof T>(obj: T, name: K, value: T[K]): void {
    Object.defineProperty(obj, name, {value, configurable: true, writable: true});
}

function unshadow<T extends object>(obj: T, name: keyof T): void {
    Reflect.deleteProperty(obj, name);
}

/**
 * No overview while TV mode is on. Every way in (Super key, hot corner,
 * Activities button, toggle-overview keybinding, app search) goes through
 * Main.overview.show/toggle/showApps, so those become no-ops; the touchpad
 * gesture is turned off. (TV mode sends the Super key home instead.)
 */
const BLOCKED_OVERVIEW_METHODS = ['show', 'showApps', 'toggle', 'selectApp'] as const;

function blocked(): void {
    // The overview stays closed.
}

export class OverviewBlocker {
    private _swipeWasEnabled: boolean | null = null;

    apply(): void {
        const overview = Main.overview;
        if (overview.visible) overview.hide();
        // Shadow the prototype methods on the instance; restore() deletes them.
        for (const name of BLOCKED_OVERVIEW_METHODS) shadow(overview, name, blocked);

        const tracker: unknown = overview._swipeTracker;
        if (isSwipeTracker(tracker)) {
            this._swipeWasEnabled = tracker.enabled;
            tracker.enabled = false;
        }
    }

    restore(): void {
        const overview = Main.overview;
        for (const name of BLOCKED_OVERVIEW_METHODS) unshadow(overview, name);
        const tracker: unknown = overview._swipeTracker;
        if (isSwipeTracker(tracker) && this._swipeWasEnabled !== null)
            tracker.enabled = this._swipeWasEnabled;
        this._swipeWasEnabled = null;
    }
}

function isSwipeTracker(tracker: unknown): tracker is {enabled: boolean} {
    return typeof tracker === 'object' && tracker !== null && 'enabled' in tracker;
}

/**
 * No window animations while TV mode is on. GNOME's window manager asks
 * _shouldAnimateActor() before animating a window being opened (map),
 * closed (destroy), minimized, unminimized or resized (maximize,
 * fullscreen); answering false makes every one of them instant.
 */
export class WindowAnimationBlocker {
    apply(): void {
        shadow(Main.wm, '_shouldAnimateActor', () => false);
    }

    restore(): void {
        unshadow(Main.wm, '_shouldAnimateActor');
    }
}

/**
 * No minimize/maximize/close buttons in app title bars while TV mode is on.
 * GTK3, GTK4 and libadwaita headerbars (client-side decorations) follow
 * GNOME's button-layout setting live, so it is set to ':' (no buttons on
 * either side). Title bars Mutter draws itself (X11 apps) are removed
 * altogether by WindowShells.
 *
 * The original layout is saved in the extension's settings rather than in
 * memory, so it is put back even if the shell crashed while TV mode was on.
 */
const WM_PREFS_SCHEMA = 'org.gnome.desktop.wm.preferences';
const NO_BUTTONS_LAYOUT = ':';

export class WindowButtonsHider {
    private readonly _settings: Gio.Settings;
    private readonly _wmPrefs = new Gio.Settings({schema_id: WM_PREFS_SCHEMA});

    constructor(settings: Gio.Settings) {
        this._settings = settings;
    }

    apply(): void {
        // Already saved means the last session never restored it (crash):
        // keep that one, the current value is our own ':'.
        if (this._settings.get_strv('saved-button-layout').length === 0)
            this._settings.set_strv('saved-button-layout', [this._wmPrefs.get_string('button-layout')]);
        this._wmPrefs.set_string('button-layout', NO_BUTTONS_LAYOUT);
    }

    restore(): void {
        const [saved] = this._settings.get_strv('saved-button-layout');
        if (saved !== undefined) this._wmPrefs.set_string('button-layout', saved);
        else this._wmPrefs.reset('button-layout');
        this._settings.set_strv('saved-button-layout', []);
    }
}

/**
 * Frees the keys of TV mode's shortcuts: GNOME binds some of them itself
 * (Super+Home switches to workspace 1, Shift+Super+Home moves the window
 * there), and while a key is bound TV mode can't grab it. While TV mode is
 * on, those accelerators are taken out of GNOME's keybindings.
 *
 * Like the button layout, the original bindings are saved in the
 * extension's settings, so they come back even after a crash.
 */
const KEYBINDING_SCHEMAS = [
    'org.gnome.desktop.wm.keybindings',
    'org.gnome.shell.keybindings',
    'org.gnome.mutter.keybindings',
    'org.gnome.mutter.wayland.keybindings',
];

type SavedBindings = Record<string, Record<string, string[]>>;

export class KeybindingFreer {
    private readonly _settings: Gio.Settings;

    constructor(settings: Gio.Settings) {
        this._settings = settings;
    }

    /** Frees `accelerators`, giving back whatever an earlier apply() took. */
    apply(accelerators: readonly string[]): void {
        this.restore();
        const source = Gio.SettingsSchemaSource.get_default();
        const saved: SavedBindings = {};
        for (const id of KEYBINDING_SCHEMAS) {
            const schema = source?.lookup(id, true);
            if (!schema) continue;
            const gsettings = new Gio.Settings({settings_schema: schema});
            const bindings: Record<string, string[]> = {};
            for (const key of schema.list_keys()) {
                if (schema.get_key(key).get_value_type().dup_string() === 'as')
                    bindings[key] = gsettings.get_strv(key);
            }
            const changed = withoutAccelerators(bindings, accelerators);
            if (Object.keys(changed).length === 0) continue;
            const savedKeys: Record<string, string[]> = {};
            for (const [key, left] of Object.entries(changed)) {
                savedKeys[key] = bindings[key] ?? [];
                gsettings.set_strv(key, left);
            }
            saved[id] = savedKeys;
        }
        if (Object.keys(saved).length > 0)
            this._settings.set_string('saved-keybindings', JSON.stringify(saved));
    }

    restore(): void {
        const json = this._settings.get_string('saved-keybindings');
        if (!json) return;
        let saved: SavedBindings = {};
        try {
            saved = JSON.parse(json) as SavedBindings;
        } catch (e) {
            console.warn(`[tvmode] bad saved-keybindings: ${e}`);
        }
        const source = Gio.SettingsSchemaSource.get_default();
        for (const [id, keys] of Object.entries(saved)) {
            const schema = source?.lookup(id, true);
            if (!schema) continue;
            const gsettings = new Gio.Settings({settings_schema: schema});
            for (const [key, accels] of Object.entries(keys)) {
                if (schema.has_key(key)) gsettings.set_strv(key, accels);
            }
        }
        this._settings.set_string('saved-keybindings', '');
    }
}

/**
 * Hides the mouse pointer once it hasn't been used for a few seconds, and
 * shows it again as soon as it moves or a button is pressed. The pointer is
 * polled rather than followed through events: app windows' events don't
 * reach the stage on X11, and a hidden pointer may stop reporting moves.
 */
const CURSOR_IDLE_MS = 5000;
const CURSOR_POLL_MS = 250;

export class CursorHider {
    private _tracker: Meta.CursorTracker | null = null;
    private _pollId = 0;
    private _hidden = false;
    private _last = '';
    private _idleMs = 0;

    apply(): void {
        this._tracker = cursorTracker();
        this._last = this._pointerState();
        this._idleMs = 0;
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CURSOR_POLL_MS, () => {
            this._poll();
            return GLib.SOURCE_CONTINUE;
        });
    }

    private _pointerState(): string {
        const [x, y, mask] = global.get_pointer();
        return `${x},${y},${mask}`;
    }

    private _poll(): void {
        const state = this._pointerState();
        if (state !== this._last) {
            this._last = state;
            this._idleMs = 0;
            this._setHidden(false);
            return;
        }
        this._idleMs += CURSOR_POLL_MS;
        if (this._idleMs >= CURSOR_IDLE_MS) this._setHidden(true);
    }

    private _setHidden(hidden: boolean): void {
        if (hidden === this._hidden || !this._tracker) return;
        this._hidden = hidden;
        setPointerHidden(this._tracker, hidden);
    }

    restore(): void {
        if (this._pollId) GLib.source_remove(this._pollId);
        this._pollId = 0;
        this._setHidden(false);
        this._tracker = null;
    }
}
