import {describe, expect, it} from 'vitest';

import {CATEGORY_ROWS, groupByCategory} from '../../src/lib/categories.js';

const rowOf = (title: string): number => CATEGORY_ROWS.findIndex(row => row.title === title);

describe('groupByCategory', () => {
    const apps = [
        {name: 'Steam', cats: 'Game;Network;'},
        {name: 'Totem', cats: 'GTK;GNOME;AudioVideo;Player;Video;'},
        {name: 'Firefox', cats: 'Network;WebBrowser;'},
        {name: 'Settings', cats: 'GNOME;GTK;Settings;'},
        {name: 'Weird', cats: 'X-Custom;'},
        {name: 'None', cats: null},
    ];
    const {rows, other} = groupByCategory(apps, app => app.cats);
    const names = (i: number): string[] => (rows[i] ?? []).map(app => app.name);

    it('has one list per category row', () => {
        expect(rows).toHaveLength(CATEGORY_ROWS.length);
    });

    it('uses the first matching row', () => {
        // Steam is a game and a network app: Games comes first.
        expect(names(rowOf('Games'))).toEqual(['Steam']);
        expect(names(rowOf('Internet'))).toEqual(['Firefox']);
    });

    it('matches any of a row’s categories', () => {
        expect(names(rowOf('Media'))).toEqual(['Totem']);
        expect(names(rowOf('System & Settings'))).toEqual(['Settings']);
    });

    it('puts the rest in Other, keeping their order', () => {
        expect(other.map(app => app.name)).toEqual(['Weird', 'None']);
    });

    it('does not match a category by prefix', () => {
        const grouped = groupByCategory(['x'], () => 'Gamepad;');
        expect(grouped.other).toEqual(['x']);
    });
});
