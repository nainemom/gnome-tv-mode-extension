/**
 * _MOTIF_WM_HINTS values: flags=decorations, then functions, decorations,
 * input mode, status. Mutter reads it live and drops (or puts back) the
 * title bar it draws for X11 windows.
 */
export const MOTIF_NO_DECORATIONS = '0x2, 0x0, 0x0, 0x0, 0x0';
export const MOTIF_ALL_DECORATIONS = '0x2, 0x0, 0x1, 0x0, 0x0';

/** The X window id in a MetaWindow description ('0x3a00007 (Firefox)'). */
export function xidFromDescription(description: string | null | undefined): string | null {
    return description?.match(/0x[0-9a-f]+/i)?.[0] ?? null;
}

/** xprop arguments that set a window's Motif hints. */
export function motifHintsCommand(xid: string, hints: string): string[] {
    return ['xprop', '-id', xid, '-f', '_MOTIF_WM_HINTS', '32c', '-set', '_MOTIF_WM_HINTS', hints];
}
