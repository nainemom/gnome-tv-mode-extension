/**
 * The color of an app icon, for tinting its tile: roughly what's left of
 * the icon after a huge blur, but leaning to its vivid colors (an even
 * average turns most icons grey) and kept dark enough for white text.
 */

export interface Rgb {
    readonly r: number;
    readonly g: number;
    readonly b: number;
}

export interface Hsl {
    /** 0-360 */
    readonly h: number;
    /** 0-1 */
    readonly s: number;
    /** 0-1 */
    readonly l: number;
}

// Greys still count a little, so a grey icon gets a grey tile.
const GREY_WEIGHT = 0.08;

/**
 * Average of an RGB(A) pixel buffer, each pixel weighted by its opacity and
 * saturation. Null if the image is fully transparent.
 */
export function iconColor(
    pixels: ArrayLike<number>,
    width: number,
    height: number,
    rowstride: number,
    channels: number,
): Rgb | null {
    let r = 0;
    let g = 0;
    let b = 0;
    let total = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * rowstride + x * channels;
            const pr = pixels[i] ?? 0;
            const pg = pixels[i + 1] ?? 0;
            const pb = pixels[i + 2] ?? 0;
            const alpha = channels === 4 ? (pixels[i + 3] ?? 0) / 255 : 1;
            const {s, l} = toHsl({r: pr, g: pg, b: pb});
            // Near-white and near-black pixels have no real hue.
            const vivid = s * (1 - Math.abs(2 * l - 1));
            const weight = alpha * (vivid + GREY_WEIGHT);
            r += pr * weight;
            g += pg * weight;
            b += pb * weight;
            total += weight;
        }
    }
    if (total === 0) return null;
    return {r: r / total, g: g / total, b: b / total};
}

/** Top and bottom of the tile's gradient: the color, dark and rich. */
export function tileGradient(color: Rgb): {readonly top: Rgb; readonly bottom: Rgb} {
    const {h, s} = toHsl(color);
    const sat = Math.min(1, s * 1.2);
    return {
        top: fromHsl({h, s: sat, l: 0.36}),
        bottom: fromHsl({h, s: sat, l: 0.22}),
    };
}

export function cssColor({r, g, b}: Rgb, alpha = 1): string {
    return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;
}

export function toHsl({r, g, b}: Rgb): Hsl {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    const d = max - min;
    if (d === 0) return {h: 0, s: 0, l};
    const s = d / (1 - Math.abs(2 * l - 1));
    let h: number;
    if (max === rn) h = ((gn - bn) / d + 6) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    return {h: h * 60, s, l};
}

export function fromHsl({h, s, l}: Hsl): Rgb {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const hp = h / 60;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    const [r, g, b] =
        hp < 1
            ? [c, x, 0]
            : hp < 2
              ? [x, c, 0]
              : hp < 3
                ? [0, c, x]
                : hp < 4
                  ? [0, x, c]
                  : hp < 5
                    ? [x, 0, c]
                    : [c, 0, x];
    const m = l - c / 2;
    return {r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255};
}
