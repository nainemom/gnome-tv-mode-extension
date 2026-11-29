/**
 * Intro: a black screen with the TV logo and a configurable text. It shows
 * at once (no fade-in), stays until GNOME has finished starting up (and at
 * least INTRO_MIN_TIME), then fades away. Once started, any key or click
 * skips it.
 *
 * At login it goes straight on the stage, above the UI group: it is there
 * the moment the stage first shows, and GNOME's startup animation (which
 * scales and fades the UI group) doesn't touch it. No modal grab during
 * startup: GNOME resets its action mode when startup completes, and a grab
 * held across that would leave the shell's keybindings off afterwards.
 */
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {verticalBox} from './compat.js';
import {SignalTracker} from './signals.js';

const INTRO_MIN_TIME = 1000;
const INTRO_FADE_TIME = 500;
const INTRO_SKIP_FADE_TIME = 200;

export class TvIntro {
    private readonly _onDone: (() => void) | null;
    private readonly _actor: St.Widget;
    private readonly _screen: St.Widget;
    private readonly _signals = new SignalTracker();
    private _done = false;
    private _fading = false;
    private _onStage = false;
    private _startingUp = false;
    private _shownAt = 0;
    private _holdId = 0;
    private _grab: Clutter.Grab | null = null;

    constructor(text: string, onDone: (() => void) | null = null) {
        this._onDone = onDone;

        // Black over every monitor, above windows and the top bar.
        this._actor = new St.Widget({
            style_class: 'tvmode-intro',
            reactive: true,
            can_focus: true,
        });
        this._actor.add_constraint(
            new Clutter.BindConstraint({
                source: global.stage,
                coordinate: Clutter.BindCoordinate.ALL,
            }),
        );

        // Everything else is centered on the primary monitor.
        this._screen = new St.Widget({layout_manager: new Clutter.BinLayout()});
        this._actor.add_child(this._screen);

        const content = new St.BoxLayout({
            ...verticalBox(),
            style_class: 'tvmode-intro-content',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        content.add_child(
            new St.Icon({
                style_class: 'tvmode-intro-logo',
                icon_name: 'video-display-symbolic',
                x_align: Clutter.ActorAlign.CENTER,
            }),
        );
        if (text) {
            const label = new St.Label({
                style_class: 'tvmode-intro-text',
                text,
                x_align: Clutter.ActorAlign.CENTER,
            });
            // Never cut the text off: wrap long text instead.
            label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            label.clutter_text.line_wrap = true;
            label.clutter_text.line_alignment = Pango.Alignment.CENTER;
            content.add_child(label);
        }
        this._screen.add_child(content);
        this._layout();
        this._signals.add(
            Main.layoutManager,
            Main.layoutManager.connect('monitors-changed', () => this._layout()),
        );

        this._actor.connect('key-press-event', () => this._skip());
        this._actor.connect('button-press-event', () => this._skip());
        this._actor.connect('touch-event', () => this._skip());
    }

    /** Monitors may not be known yet this early in startup: then fill the stage. */
    private _layout(): void {
        const monitor = Main.layoutManager.primaryMonitor;
        if (monitor) {
            this._screen.set_position(monitor.x, monitor.y);
            this._screen.set_size(monitor.width, monitor.height);
        } else {
            this._screen.set_position(0, 0);
            this._screen.set_size(global.stage.width, global.stage.height);
        }
    }

    play(): void {
        this._shownAt = GLib.get_monotonic_time();
        this._startingUp = Main.layoutManager._startingUp;
        if (this._startingUp) {
            this._onStage = true;
            global.stage.add_child(this._actor);
            // Stay on top of anything GNOME adds to the stage meanwhile.
            const raise = (): void => global.stage.set_child_above_sibling(this._actor, null);
            this._signals.add(Main.layoutManager, Main.layoutManager.connect('startup-prepared', raise));
            this._signals.add(
                Main.layoutManager,
                Main.layoutManager.connect('startup-complete', () => {
                    this._startingUp = false;
                    raise();
                    this._scheduleFadeOut();
                }),
            );
        } else {
            Main.layoutManager.addTopChrome(this._actor);
            // Hold the input while the intro runs, so keys don't reach apps.
            try {
                this._grab = Main.pushModal(this._actor, {actionMode: Shell.ActionMode.NONE});
            } catch {
                this._grab = null;
            }
            this._scheduleFadeOut();
        }
        this._actor.grab_key_focus();
    }

    /** Fade out once it has been up for INTRO_MIN_TIME. */
    private _scheduleFadeOut(): void {
        const elapsed = (GLib.get_monotonic_time() - this._shownAt) / 1000;
        const wait = Math.max(0, Math.round(INTRO_MIN_TIME - elapsed));
        this._holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, wait, () => {
            this._holdId = 0;
            this._fadeOut(INTRO_FADE_TIME);
            return GLib.SOURCE_REMOVE;
        });
    }

    private _skip(): boolean {
        // Skipping during startup would just show GNOME still loading.
        if (!this._startingUp) this._fadeOut(INTRO_SKIP_FADE_TIME);
        return Clutter.EVENT_STOP;
    }

    private _fadeOut(duration: number): void {
        if (this._fading || this._done) return;
        this._fading = true;
        this._clearHold();
        this._releaseInput();
        this._actor.ease({
            opacity: 0,
            duration,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => this.destroy(),
        });
    }

    private _clearHold(): void {
        if (this._holdId) {
            GLib.source_remove(this._holdId);
            this._holdId = 0;
        }
    }

    private _releaseInput(): void {
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
    }

    destroy(): void {
        if (this._done) return;
        this._done = true;
        this._signals.disconnectAll();
        this._clearHold();
        this._releaseInput();
        if (!this._onStage) Main.layoutManager.removeChrome(this._actor);
        this._actor.destroy();
        this._onDone?.();
    }
}
