/**
 * The few GNOME Shell APIs that differ between the supported versions
 * (metadata.json's shell-version). The types are GNOME's newest; older
 * versions are described here.
 */
import Clutter from 'gi://Clutter';
import type St from 'gi://St';
import {PACKAGE_VERSION} from 'resource:///org/gnome/shell/misc/config.js';

export const SHELL_MAJOR = Number.parseInt(PACKAGE_VERSION, 10);

/** St.BoxLayout got 'orientation' in GNOME 48; before that it was 'vertical'. */
export function verticalBox(): Partial<St.BoxLayout.ConstructorProps> {
    return SHELL_MAJOR >= 48 ? {orientation: Clutter.Orientation.VERTICAL} : {vertical: true};
}

/**
 * St.ButtonMask's values are ONE/TWO/THREE before GNOME 51 and
 * PRIMARY/MIDDLE/SECONDARY since; the numbers are the same.
 */
export const ALL_MOUSE_BUTTONS = (1 | 2 | 4) as St.ButtonMask;
