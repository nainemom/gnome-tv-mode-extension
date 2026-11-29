import {describe, expect, it} from 'vitest';

import {MOTIF_NO_DECORATIONS, motifHintsCommand, xidFromDescription} from '../../src/lib/x11.js';

describe('xidFromDescription', () => {
    it('finds the X window id', () => {
        expect(xidFromDescription('0x3A00007 (Firefox)')).toBe('0x3A00007');
    });

    it('is null for Wayland windows and missing descriptions', () => {
        expect(xidFromDescription('W12')).toBeNull();
        expect(xidFromDescription(null)).toBeNull();
        expect(xidFromDescription(undefined)).toBeNull();
    });
});

describe('motifHintsCommand', () => {
    it('builds the xprop call', () => {
        expect(motifHintsCommand('0x1', MOTIF_NO_DECORATIONS)).toEqual([
            'xprop',
            '-id',
            '0x1',
            '-f',
            '_MOTIF_WM_HINTS',
            '32c',
            '-set',
            '_MOTIF_WM_HINTS',
            MOTIF_NO_DECORATIONS,
        ]);
    });
});
