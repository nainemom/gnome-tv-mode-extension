export function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

export interface Range {
    readonly lower: number;
    readonly upper: number;
    readonly pageSize: number;
}

/**
 * Where a scroll position (`value`) has to go so [start, end] plus `margin`
 * on both sides is in view, moving as little as possible.
 */
export function scrollTarget(
    range: Range,
    value: number,
    start: number,
    end: number,
    margin: number,
): number {
    const maxValue = Math.max(range.lower, range.upper - range.pageSize);
    let target = value;
    if (start - margin < value) target = start - margin;
    else if (end + margin > value + range.pageSize) target = end + margin - range.pageSize;
    return clamp(target, range.lower, maxValue);
}

/** A scroll position moved by `delta`, kept in range. */
export function scrollBy(range: Range, value: number, delta: number): number {
    return clamp(value + delta, range.lower, Math.max(range.lower, range.upper - range.pageSize));
}

export interface Rect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

/**
 * Where to draw a window's buffer (frame plus shadows and other margins) so
 * the frame covers a box of `width` x `height` at (x, y), centered and
 * cropped to fit. Null for a window that has no size yet.
 */
export function coverFrame(box: Rect, frame: Rect, buffer: Rect): Rect | null {
    if (frame.width <= 0 || frame.height <= 0) return null;
    const scale = Math.max(box.width / frame.width, box.height / frame.height);
    const x = box.x + (box.width - frame.width * scale) / 2 + (buffer.x - frame.x) * scale;
    const y = box.y + (box.height - frame.height * scale) / 2 + (buffer.y - frame.y) * scale;
    return {
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(buffer.width * scale),
        height: Math.round(buffer.height * scale),
    };
}

/** Top-left corner that centers `frame` in `area` (never left of or above it). */
export function centerIn(area: Rect, frame: Pick<Rect, 'width' | 'height'>): {x: number; y: number} {
    return {
        x: area.x + Math.max(0, Math.round((area.width - frame.width) / 2)),
        y: area.y + Math.max(0, Math.round((area.height - frame.height) / 2)),
    };
}

/** True when `frame` fills `area` exactly (a maximized window has settled). */
export function fillsArea(area: Rect, frame: Rect): boolean {
    return frame.width === area.width && frame.height === area.height;
}
