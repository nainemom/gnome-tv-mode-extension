import {describe, expect, it} from 'vitest';

import {cssColor, fromHsl, iconColor, tileGradient, toHsl} from '../../src/lib/color.js';

/** An RGBA buffer from [r, g, b, a] pixels, in one row. */
function rgba(...pixels: number[][]): Uint8Array {
    return new Uint8Array(pixels.flat());
}

describe('iconColor', () => {
    it('is null for a fully transparent icon', () => {
        expect(iconColor(rgba([255, 0, 0, 0], [0, 0, 255, 0]), 2, 1, 8, 4)).toBeNull();
    });

    it('leans to the vivid color over white and black', () => {
        const color = iconColor(rgba([255, 255, 255, 255], [0, 0, 0, 255], [30, 100, 220, 255]), 3, 1, 12, 4);
        expect(color).not.toBeNull();
        const {h, s} = toHsl(color ?? {r: 0, g: 0, b: 0});
        expect(h).toBeGreaterThan(200);
        expect(h).toBeLessThan(230);
        expect(s).toBeGreaterThan(0.5);
    });

    it('ignores transparent pixels', () => {
        const color = iconColor(rgba([255, 0, 0, 0], [0, 200, 0, 255]), 2, 1, 8, 4);
        expect(color?.r).toBeCloseTo(0);
        expect(color?.g).toBeCloseTo(200);
    });

    it('gives a grey icon a grey color', () => {
        const color = iconColor(rgba([120, 120, 120, 255], [200, 200, 200, 255]), 2, 1, 8, 4);
        expect(toHsl(color ?? {r: 0, g: 0, b: 0}).s).toBe(0);
    });

    it('reads RGB pixels and skips row padding', () => {
        const pixels = new Uint8Array([10, 20, 30, 99, 10, 20, 30, 99]);
        const color = iconColor(pixels, 1, 2, 4, 3);
        expect(color?.r).toBeCloseTo(10);
        expect(color?.b).toBeCloseTo(30);
    });
});

describe('tileGradient', () => {
    it('keeps the hue, darker at the bottom, dark enough for white text', () => {
        const {top, bottom} = tileGradient({r: 30, g: 100, b: 220});
        expect(toHsl(top).h).toBeCloseTo(toHsl({r: 30, g: 100, b: 220}).h, 0);
        expect(toHsl(top).l).toBeGreaterThan(toHsl(bottom).l);
        expect(toHsl(top).l).toBeLessThan(0.4);
    });
});

describe('hsl', () => {
    it('round-trips', () => {
        for (const c of [
            {r: 255, g: 0, b: 0},
            {r: 12, g: 200, b: 90},
            {r: 40, g: 40, b: 200},
            {r: 128, g: 128, b: 128},
        ]) {
            const back = fromHsl(toHsl(c));
            expect(back.r).toBeCloseTo(c.r);
            expect(back.g).toBeCloseTo(c.g);
            expect(back.b).toBeCloseTo(c.b);
        }
    });
});

describe('cssColor', () => {
    it('rounds the channels', () => {
        expect(cssColor({r: 1.4, g: 2.6, b: 3}, 0.5)).toBe('rgba(1, 3, 3, 0.5)');
    });
});
