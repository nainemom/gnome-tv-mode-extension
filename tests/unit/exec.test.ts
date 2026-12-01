import {describe, expect, it} from 'vitest';

import {
    ELECTRON_NO_TITLE_BAR,
    findExecProgram,
    insertAfterProgram,
    isAppImageHeader,
    scriptPaths,
} from '../../src/lib/exec.js';

describe('findExecProgram', () => {
    it('finds a plain program', () => {
        expect(findExecProgram('/usr/bin/slack %U')).toEqual({program: '/usr/bin/slack', end: 14});
    });

    it('skips an env prefix and its variables', () => {
        const exec = 'env BAMF_DESKTOP_FILE_HINT=/x.desktop GDK_BACKEND=x11 /snap/bin/code --new-window';
        const found = findExecProgram(exec);
        expect(found?.program).toBe('/snap/bin/code');
        expect(exec.slice(0, found?.end)).toMatch(/code$/);
    });

    it('accepts an absolute env', () => {
        expect(findExecProgram('/usr/bin/env FOO=1 discord')?.program).toBe('discord');
    });

    it('unquotes a quoted program with escapes', () => {
        const exec = '"/opt/My App/app\\"x" --flag';
        expect(findExecProgram(exec)).toEqual({program: '/opt/My App/app"x', end: 20});
    });

    it('returns null for an empty line or a bare env', () => {
        expect(findExecProgram('')).toBeNull();
        expect(findExecProgram('   ')).toBeNull();
        expect(findExecProgram('env A=1 B=2')).toBeNull();
    });
});

describe('insertAfterProgram', () => {
    it('puts the flag right after the program, keeping the arguments', () => {
        const exec = 'env A=1 /usr/bin/code --unity-launch %F';
        const found = findExecProgram(exec);
        if (!found) throw new Error('no program');
        expect(insertAfterProgram(exec, found, ELECTRON_NO_TITLE_BAR)).toBe(
            `env A=1 /usr/bin/code ${ELECTRON_NO_TITLE_BAR} --unity-launch %F`,
        );
    });

    it('works with no arguments', () => {
        const found = findExecProgram('slack');
        if (!found) throw new Error('no program');
        expect(insertAfterProgram('slack', found, '--x')).toBe('slack --x');
    });
});

describe('scriptPaths', () => {
    it('lists the paths a launcher script mentions', () => {
        const script = '#!/bin/sh\nexec /usr/share/code/code --foo "$@"\n';
        expect(scriptPaths(script)).toEqual(['/bin/sh', '/usr/share/code/code']);
    });

    it('ignores files that are not scripts', () => {
        expect(scriptPaths('\x7fELF /usr/lib/x')).toEqual([]);
    });
});

describe('isAppImageHeader', () => {
    const elf = [0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0];

    it('accepts both AppImage formats', () => {
        expect(isAppImageHeader(Uint8Array.from([...elf, 0x41, 0x49, 2]))).toBe(true);
        expect(isAppImageHeader(Uint8Array.from([...elf, 0x41, 0x49, 1]))).toBe(true);
    });

    it('rejects a plain ELF binary, another magic, or too few bytes', () => {
        expect(isAppImageHeader(Uint8Array.from([...elf, 0, 0, 0]))).toBe(false);
        expect(isAppImageHeader(Uint8Array.from([...elf, 0x41, 0x49, 3]))).toBe(false);
        expect(
            isAppImageHeader(Uint8Array.from([0x23, 0x21, 0x2f, 0x62, ...elf.slice(4), 0x41, 0x49, 2])),
        ).toBe(false);
        expect(isAppImageHeader(Uint8Array.from(elf))).toBe(false);
    });
});
