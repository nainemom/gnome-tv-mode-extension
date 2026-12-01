/**
 * Desktop file Exec lines, and turning off the title bar Electron apps draw.
 *
 * Electron (Chromium) apps such as Slack, VS Code or Discord run as native
 * Wayland apps and draw their own title bar (title and a close button);
 * nothing outside the app can take it away. Chromium's
 * WaylandWindowDecorations feature turns it off, but only as a flag given
 * when the app starts, so apps launched from home get it.
 */
export const ELECTRON_NO_TITLE_BAR = '--disable-features=WaylandWindowDecorations';

/** Files every Electron/Chromium build ships next to its executable. */
export const CHROMIUM_MARKERS: readonly string[] = ['chrome_100_percent.pak', 'v8_context_snapshot.bin'];

export interface ExecProgram {
    /** The program, unquoted. */
    readonly program: string;
    /** Index in the Exec line right after the program. */
    readonly end: number;
}

/**
 * Where the program ends in a desktop file's Exec line (after an
 * `env VAR=value ...` prefix), and what the program is.
 */
export function findExecProgram(exec: string): ExecProgram | null {
    let sawEnv = false;
    for (const match of exec.matchAll(/"(?:\\.|[^"\\])*"|\S+/g)) {
        const token = match[0];
        if (!sawEnv && (token === 'env' || token.endsWith('/env'))) {
            sawEnv = true;
            continue;
        }
        if (sawEnv && !token.startsWith('"') && token.includes('=')) continue;
        const program = token.startsWith('"') ? token.slice(1, -1).replace(/\\(.)/g, '$1') : token;
        return {program, end: match.index + token.length};
    }
    return null;
}

/** The Exec line with `flag` put right after the program. */
export function insertAfterProgram(exec: string, found: ExecProgram, flag: string): string {
    return `${exec.slice(0, found.end)} ${flag}${exec.slice(found.end)}`;
}

/** Absolute paths a launcher script mentions (like /usr/share/code/code). */
export function scriptPaths(text: string): string[] {
    if (!text.startsWith('#!')) return [];
    return Array.from(text.matchAll(/\/[\w.+/-]+/g), match => match[0]);
}

/** Bytes needed to tell an AppImage by its header (see isAppImageHeader). */
export const APPIMAGE_HEADER_SIZE = 11;

/**
 * True for an AppImage: an ELF file with the AppImage magic ("AI" and the
 * format version, 1 or 2) at offset 8. Its files (Chromium's, for an
 * Electron app) are packed inside, so they can't be seen next to it.
 */
export function isAppImageHeader(bytes: Uint8Array): boolean {
    return (
        bytes.length >= APPIMAGE_HEADER_SIZE &&
        bytes[0] === 0x7f &&
        bytes[1] === 0x45 && // E
        bytes[2] === 0x4c && // L
        bytes[3] === 0x46 && // F
        bytes[8] === 0x41 && // A
        bytes[9] === 0x49 && // I
        (bytes[10] === 1 || bytes[10] === 2)
    );
}
