import {describe, expect, it} from 'vitest';

import {closestIndex, nextRow, stepInRow} from '../../src/lib/navigation.js';

describe('nextRow', () => {
    it('moves to the neighbor row', () => {
        expect(nextRow([3, 2, 4], 0, 1)).toBe(1);
        expect(nextRow([3, 2, 4], 2, -1)).toBe(1);
    });

    it('skips empty rows', () => {
        expect(nextRow([3, 0, 0, 4], 0, 1)).toBe(3);
        expect(nextRow([3, 0, 0, 4], 3, -1)).toBe(0);
    });

    it('stops at the ends', () => {
        expect(nextRow([3, 2], 0, -1)).toBeNull();
        expect(nextRow([3, 2], 1, 1)).toBeNull();
        expect(nextRow([3, 0], 0, 1)).toBeNull();
    });
});

describe('closestIndex', () => {
    it('picks the nearest value', () => {
        expect(closestIndex([0, 100, 200], 140)).toBe(1);
        expect(closestIndex([0, 100, 200], 1000)).toBe(2);
    });

    it('prefers the first on a tie', () => {
        expect(closestIndex([0, 100], 50)).toBe(0);
    });

    it('is -1 for no values', () => {
        expect(closestIndex([], 5)).toBe(-1);
    });
});

describe('stepInRow', () => {
    it('moves and stays in the row', () => {
        expect(stepInRow(5, 2, 1)).toBe(3);
        expect(stepInRow(5, 4, 1)).toBe(4);
        expect(stepInRow(5, 0, -1)).toBe(0);
    });
});
