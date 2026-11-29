import {describe, expect, it} from 'vitest';

import {centerIn, clamp, coverFrame, fillsArea, scrollBy, scrollTarget} from '../../src/lib/geometry.js';

describe('clamp', () => {
    it('keeps a value in range', () => {
        expect(clamp(5, 0, 10)).toBe(5);
        expect(clamp(-1, 0, 10)).toBe(0);
        expect(clamp(11, 0, 10)).toBe(10);
    });
});

describe('scrollTarget', () => {
    const range = {lower: 0, upper: 1000, pageSize: 200};

    it('stays put when the item is in view', () => {
        expect(scrollTarget(range, 100, 150, 250, 10)).toBe(100);
    });

    it('scrolls back to show an item before the view, with margin', () => {
        expect(scrollTarget(range, 300, 250, 350, 20)).toBe(230);
    });

    it('scrolls forward to show an item after the view, with margin', () => {
        expect(scrollTarget(range, 0, 250, 350, 20)).toBe(170);
    });

    it('never goes past the ends', () => {
        expect(scrollTarget(range, 100, 0, 50, 100)).toBe(0);
        expect(scrollTarget(range, 500, 950, 1000, 100)).toBe(800);
    });

    it('handles content smaller than the page', () => {
        expect(scrollTarget({lower: 0, upper: 100, pageSize: 200}, 0, 50, 90, 50)).toBe(0);
    });
});

describe('scrollBy', () => {
    const range = {lower: 0, upper: 1000, pageSize: 200};
    it('moves and clamps', () => {
        expect(scrollBy(range, 100, 80)).toBe(180);
        expect(scrollBy(range, 790, 80)).toBe(800);
        expect(scrollBy(range, 10, -80)).toBe(0);
    });
});

describe('coverFrame', () => {
    it('fills the box with the frame, cropping the longer side', () => {
        // 16:9 frame into a square box: scale by height, crop width.
        const box = {x: 0, y: 0, width: 90, height: 90};
        const frame = {x: 0, y: 0, width: 160, height: 90};
        expect(coverFrame(box, frame, frame)).toEqual({x: -35, y: 0, width: 160, height: 90});
    });

    it('leaves the buffer margins (shadows) outside the box', () => {
        const box = {x: 10, y: 20, width: 100, height: 50};
        const frame = {x: 100, y: 100, width: 200, height: 100};
        const buffer = {x: 90, y: 90, width: 220, height: 120};
        expect(coverFrame(box, frame, buffer)).toEqual({x: 5, y: 15, width: 110, height: 60});
    });

    it('is null for a window with no size yet', () => {
        const empty = {x: 0, y: 0, width: 0, height: 0};
        expect(coverFrame({x: 0, y: 0, width: 10, height: 10}, empty, empty)).toBeNull();
    });
});

describe('centerIn', () => {
    const area = {x: 100, y: 50, width: 1000, height: 600};

    it('centers a small window', () => {
        expect(centerIn(area, {width: 200, height: 200})).toEqual({x: 500, y: 250});
    });

    it('pins a window bigger than the area to its corner', () => {
        expect(centerIn(area, {width: 2000, height: 700})).toEqual({x: 100, y: 50});
    });
});

describe('fillsArea', () => {
    it('compares sizes only', () => {
        expect(fillsArea({x: 0, y: 0, width: 10, height: 5}, {x: 3, y: 3, width: 10, height: 5})).toBe(true);
        expect(fillsArea({x: 0, y: 0, width: 10, height: 5}, {x: 0, y: 0, width: 10, height: 4})).toBe(false);
    });
});
