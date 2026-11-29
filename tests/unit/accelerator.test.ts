import {describe, expect, it} from 'vitest';

import {formatAccelerator, normalizeAccelerator, withoutAccelerators} from '../../src/lib/accelerator.js';

describe('formatAccelerator', () => {
    it.each([
        ['<Shift>Delete', 'Shift+Delete'],
        ['<Shift><Control>Delete', 'Shift+Ctrl+Delete'],
        ['<Primary>q', 'Ctrl+Q'],
        ['<Super><Alt>Home', 'Super+Alt+Home'],
        ['Home', 'Home'],
        ['<Hyper>x', 'Hyper+X'],
        ['XF86MenuKB', 'MenuKB'],
        ['XF86HomePage', 'HomePage'],
    ])('%s -> %s', (accel, expected) => {
        expect(formatAccelerator(accel, 'Disabled')).toBe(expected);
    });

    it('shows the disabled text for no shortcut', () => {
        expect(formatAccelerator('', 'Off')).toBe('Off');
        expect(formatAccelerator(undefined, 'Off')).toBe('Off');
    });
});

describe('normalizeAccelerator', () => {
    it('ignores modifier order, aliases and case', () => {
        expect(normalizeAccelerator('<Super><Shift>Home')).toBe(normalizeAccelerator('<Shift><Super>home'));
        expect(normalizeAccelerator('<Primary>q')).toBe(normalizeAccelerator('<Control>Q'));
        expect(normalizeAccelerator('<Super>Home')).not.toBe(normalizeAccelerator('<Shift><Super>Home'));
    });
});

describe('withoutAccelerators', () => {
    it('removes the taken accelerators and keeps only the keys that changed', () => {
        const bindings = {
            'switch-to-workspace-1': ['<Super>Home', '<Super>1'],
            'move-to-workspace-1': ['<Super><Shift>Home'],
            close: ['<Alt>F4'],
        };
        expect(withoutAccelerators(bindings, ['<Super>Home', '<Shift><Super>Home', ''])).toEqual({
            'switch-to-workspace-1': ['<Super>1'],
            'move-to-workspace-1': [],
        });
    });
});
