import {describe, expect, it} from 'vitest';

import {isWebAppId} from '../../src/lib/webApps.js';

const ID = 'agimnkijcaahngcdmfeangaknmldooml'; // 32 letters a-p

describe('isWebAppId', () => {
    it('matches Wayland app ids of browser web apps', () => {
        expect(isWebAppId(`chrome-${ID}-Default`)).toBe(true);
        expect(isWebAppId(`chrome-${ID}-Profile_1`)).toBe(true);
        expect(isWebAppId(`brave-${ID}-Default`)).toBe(true);
        expect(isWebAppId(`msedge-${ID}-Default`)).toBe(true);
    });

    it('matches the X11 class', () => {
        expect(isWebAppId(`crx_${ID}`)).toBe(true);
    });

    it('leaves the browser itself and other apps alone', () => {
        expect(isWebAppId('google-chrome')).toBe(false);
        expect(isWebAppId('Google-chrome')).toBe(false);
        expect(isWebAppId('chromium')).toBe(false);
        expect(isWebAppId('org.gnome.Nautilus')).toBe(false);
        expect(isWebAppId(`chrome-${ID}`)).toBe(false);
        expect(isWebAppId(`chrome-${ID.slice(1)}z-Default`)).toBe(false);
        expect(isWebAppId(`crx_${ID}x`)).toBe(false);
        expect(isWebAppId(null)).toBe(false);
        expect(isWebAppId('')).toBe(false);
    });
});
