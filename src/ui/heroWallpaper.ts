/**
 * The wallpaper as it is (sharp, in color) over the top half of home,
 * fading into the blurred, darkened wallpaper behind the app rows. A
 * second wallpaper actor of GNOME's own, so the wallpaper effects home adds
 * don't reach it, and a new wallpaper shows up in it as well.
 */
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {clamp} from '../lib/geometry.js';
import {createVerticalFade} from './verticalFade.js';

// Fully shown down to FADE_START, gone FADE_PAST_ROWS below where home's
// rows start (fractions of the screen height): a long, soft gradient.
const FADE_START = 0.08;
const FADE_PAST_ROWS = 0.12;

export class HeroWallpaper {
    readonly actor: St.Widget;
    private readonly _manager: Background.BackgroundManager;
    private readonly _fade = createVerticalFade();

    constructor() {
        this.actor = new St.Widget({layout_manager: new Clutter.BinLayout()});
        this._manager = new Background.BackgroundManager({
            container: this.actor,
            monitorIndex: Main.layoutManager.primaryIndex,
            vignette: false,
            // Sized by the container (BinLayout) instead.
            controlPosition: false,
        });
        // Darker behind the top bar, so its text stays readable.
        this.actor.add_child(
            new St.Widget({style_class: 'tvmode-hero-scrim', y_align: Clutter.ActorAlign.START}),
        );
        this.actor.add_effect(this._fade);
    }

    destroy(): void {
        this._manager.destroy();
        this.actor.destroy();
    }

    /** Cover the primary monitor; the rows start at `rowsTop` (a fraction of its height). */
    relayout(rowsTop: number): void {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;
        this.actor.set_position(monitor.x, monitor.y);
        this.actor.set_size(monitor.width, monitor.height);
        const end = Math.min(1, rowsTop + FADE_PAST_ROWS);
        this._fade.setFade(monitor.height, monitor.height * FADE_START, monitor.height * end);
    }

    /** Fade away as home scrolls down to the rows (`scrolled` pixels), gone by `distance`. */
    setScrolled(scrolled: number, distance: number): void {
        this.actor.opacity = Math.round(255 * (1 - clamp(scrolled / Math.max(1, distance), 0, 1)));
    }
}
