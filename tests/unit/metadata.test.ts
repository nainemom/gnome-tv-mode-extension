import {readFileSync} from 'node:fs';

import {describe, expect, it} from 'vitest';

const root = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');

/** GNOME versions the integration tests run on (tests/integration/versions). */
const testedVersions = read('tests/integration/versions')
    .split('\n')
    .filter(line => line.trim() && !line.startsWith('#'))
    .map(line => line.split(/\s+/)[0]);

describe('supported GNOME versions', () => {
    it('metadata.json claims exactly the versions the integration tests cover', () => {
        const metadata: unknown = JSON.parse(read('metadata.json'));
        expect(metadata).toMatchObject({'shell-version': testedVersions});
    });

    it('the test runner extension loads on the same versions', () => {
        const metadata: unknown = JSON.parse(read('tests/integration/extension/metadata.json'));
        expect(metadata).toMatchObject({'shell-version': testedVersions});
    });
});

describe('metadata.json', () => {
    // extensions.gnome.org refuses uploads without it.
    it('links to the project page', () => {
        const metadata = JSON.parse(read('metadata.json')) as {url?: unknown};
        expect(metadata.url).toMatch(/^https:\/\//);
    });
});
