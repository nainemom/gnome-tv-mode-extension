import {describe, expect, it} from 'vitest';

import {formatAccelerator} from '../../src/lib/accelerator.js';

describe('formatAccelerator', () => {
    it.each([
        ['<Shift>Delete', 'Shift+Delete'],
        ['<Shift><Control>Delete', 'Shift+Ctrl+Delete'],
        ['<Primary>q', 'Ctrl+Q'],
        ['<Super><Alt>Home', 'Super+Alt+Home'],
        ['Home', 'Home'],
        ['<Hyper>x', 'Hyper+X'],
    ])('%s -> %s', (accel, expected) => {
        expect(formatAccelerator(accel, 'Disabled')).toBe(expected);
    });

    it('shows the disabled text for no shortcut', () => {
        expect(formatAccelerator('', 'Off')).toBe('Off');
        expect(formatAccelerator(undefined, 'Off')).toBe('Off');
    });
});
