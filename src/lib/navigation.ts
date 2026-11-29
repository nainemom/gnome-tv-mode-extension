/**
 * The row to move to from row `from` going `dy` (-1 up, 1 down), skipping
 * empty rows. Null at the top or bottom.
 */
export function nextRow(rowLengths: readonly number[], from: number, dy: -1 | 1): number | null {
    let target = from + dy;
    while (target >= 0 && target < rowLengths.length && rowLengths[target] === 0) target += dy;
    return target >= 0 && target < rowLengths.length ? target : null;
}

/** Index of the value closest to `x` (the first one on a tie), or -1 if empty. */
export function closestIndex(values: readonly number[], x: number): number {
    let best = -1;
    values.forEach((value, i) => {
        const current = values[best];
        if (current === undefined || Math.abs(value - x) < Math.abs(current - x)) best = i;
    });
    return best;
}

/** The item index after moving `dx` within a row of `length` items, kept in the row. */
export function stepInRow(length: number, from: number, dx: number): number {
    return Math.min(Math.max(from + dx, 0), length - 1);
}
