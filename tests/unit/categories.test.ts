import {describe, expect, it} from 'vitest';

import {CATEGORY_ROWS, groupByCategory} from '../../src/lib/categories.js';

const rowOf = (title: string): number => CATEGORY_ROWS.findIndex(row => row.title === title);

describe('groupByCategory', () => {
    const apps = [
        {name: 'Steam', cats: 'Game;Network;'},
        {name: 'Totem', cats: 'GTK;GNOME;AudioVideo;Player;Video;'},
        {name: 'GIMP', cats: 'Graphics;2DGraphics;'},
        {name: 'Firefox', cats: 'Network;WebBrowser;'},
        {name: 'Builder', cats: 'GNOME;GTK;Development;IDE;'},
        {name: 'Settings', cats: 'GNOME;GTK;Settings;'},
        {name: 'Weird', cats: 'X-Custom;'},
        {name: 'None', cats: null},
    ];
    const rows = groupByCategory(apps, app => app.cats);
    const names = (title: string): string[] => (rows[rowOf(title)] ?? []).map(app => app.name);

    it('has one list per category row', () => {
        expect(rows).toHaveLength(CATEGORY_ROWS.length);
    });

    it('uses the first matching row', () => {
        // Steam is a game and a network app: Games comes first.
        expect(names('Games')).toEqual(['Steam']);
        expect(names('Internet')).toEqual(['Firefox']);
    });

    it('matches any of a row’s categories', () => {
        expect(names('Media')).toEqual(['Totem', 'GIMP']);
        expect(names('Productivity & Tools')).toEqual(['Builder', 'Settings', 'Weird', 'None']);
    });

    it('puts apps matching no row in the last row, keeping their order', () => {
        const last = rows.at(-1)?.map(app => app.name);
        expect(last?.slice(-2)).toEqual(['Weird', 'None']);
    });

    it('does not match a category by prefix', () => {
        const grouped = groupByCategory(['x'], () => 'Gamepad;');
        expect(grouped.at(-1)).toEqual(['x']);
    });
});
