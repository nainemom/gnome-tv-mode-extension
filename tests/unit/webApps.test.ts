import {describe, expect, it} from 'vitest';

import {isWebAppId} from '../../src/lib/webApps.js';

const ID = 'agimnkijcaahngcdmfeangaknmldooml'; // 32 letters a-p

describe('isWebAppId', () => {
    it('matches Wayland app ids of installed web apps (PWAs)', () => {
        expect(isWebAppId(`chrome-${ID}-Default`)).toBe(true);
        expect(isWebAppId(`chrome-${ID}-Profile 1`)).toBe(true);
        expect(isWebAppId(`brave-${ID}-Default`)).toBe(true);
        expect(isWebAppId(`msedge-${ID}-Default`)).toBe(true);
    });

    it('matches Wayland app ids of sites opened as apps (--app=URL)', () => {
        expect(isWebAppId('brave-google.com__-Default')).toBe(true);
        expect(isWebAppId('chrome-mail.google.com__mail_u_0_-Default')).toBe(true);
        expect(isWebAppId('chromium-my-site.example.org__a-b_-Profile 2')).toBe(true);
    });

    it('matches the X11 instance names', () => {
        expect(isWebAppId(`crx_${ID}`)).toBe(true);
        expect(isWebAppId('google.com__')).toBe(true);
        expect(isWebAppId('mail.google.com__mail_u_0_')).toBe(true);
    });

    it('leaves the browsers themselves and other apps alone', () => {
        for (const id of [
            'google-chrome',
            'Google-chrome',
            'brave-browser',
            'Brave-browser',
            'chromium',
            'org.gnome.Nautilus',
            'com.brave.Browser',
            `chrome-${ID}`,
            `chrome-${ID.slice(1)}z-Default`,
            `crx_${ID}x`,
            'my__app',
            '',
        ]) {
            expect(isWebAppId(id), id).toBe(false);
        }
        expect(isWebAppId(null)).toBe(false);
    });
});
