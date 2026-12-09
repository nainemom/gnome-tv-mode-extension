<img src="assets/icon.svg" alt="TV Mode icon" width="96" align="right">

# TV Mode

A GNOME Shell extension that makes the desktop usable on a TV, from the couch, with a remote, a controller or a keyboard.

TV Mode turns GNOME into a simple "smart TV" style interface: a home screen of big app tiles, apps that always open full screen, and two remote buttons to get around. Turn it off from Quick Settings and you have your normal GNOME desktop back.

Supports GNOME Shell 46, 47, 48, 49, 50 and 51.

**Keywords:** big screen, TV, couch, living room, HTPC, media center, home theater, 10-foot UI, remote control, gamepad, controller, kiosk, smart TV, launcher.

![The TV Mode home screen: pinned apps as big tiles over the wallpaper, then rows of apps by category](screenshots/home.png)

## Screenshots

|                                                                                                                    |                                                                         |
| :----------------------------------------------------------------------------------------------------------------: | :---------------------------------------------------------------------: |
| ![Home with the open video player and file manager as live tiles above the pinned apps](screenshots/open-apps.png) | ![The TV Mode toggle in Quick Settings](screenshots/quick-settings.png) |
|                              Press Home to go home. Open apps appear in the first row                              |               Turn TV mode on and off from Quick Settings               |

## Features

- **Home screen.** Rows of app tiles drawn over the wallpaper:
    - your open apps (one tile per window),
    - the apps pinned to the dash, as bigger tiles,
    - every other app grouped into rows: Games, Media, Internet, and Productivity & Tools (apps without a matching category go in the last row).
    - Hide apps you don't want to see. They move to a Hidden row at the bottom, where you can unhide them.
- **Apps open full screen.** Every window opens fullscreen on a black backdrop; one that can't be fullscreen opens however it likes, as in plain GNOME. After that it's yours: leave fullscreen or resize it and it stays that way. Title bars and window buttons are left as the app and GNOME draw them.
- **Remote Home button** opens the Home menu. In an app: **Home Screen** (hides the app and shows home) and **Close**. On the home screen: **Lock**, **Log Out**, **Restart**, **Power Off** (each only when GNOME allows it, and asking first like GNOME's own menu) and **Close All Apps**. Press Home or Back again to close the menu. The key can be changed in the extension's settings.
- **Super key** hides the open apps and shows the home screen right away.
- **Nothing in the way.** No overview, no Activities button, no hot corner, no Super key and no workspace gestures. There is only home and the app in front. The top bar is bigger, has the clock on the left, and is hidden while an app is on screen.
- **Arrow-key navigation** on the home screen, so a remote's D-pad or a keyboard is all you need.
- **Intro screen** with a TV logo and your own text, shown while GNOME starts.
- **Mouse pointer hides** after 5 seconds without use.
- **Quick Settings toggle** to turn TV mode on and off. Everything it changed (keybindings, the top bar, window sizes) is put back when you turn it off.

## Install

### From GNOME Extensions

Install it from [extensions.gnome.org](https://extensions.gnome.org/) with the Extension Manager app or the browser add-on.

### From a release

Every change on `master` is published as a [release](https://github.com/nainemom/gnome-tv-mode-extension/releases). Download the `.shell-extension.zip` from the latest one, then:

```sh
gnome-extensions install --force tvmode@nainemom.github.io.shell-extension.zip
```

On Wayland, log out and back in to load the extension.

### From source

You need Node.js 24 or newer, `glib-compile-schemas` and the `gnome-extensions` tool.

```sh
npm ci
npm run extension:install
```

On Wayland, log out and back in to load the extension. To remove it:

```sh
npm run extension:remove
```

## Settings

Open the settings from the Extensions app, or run:

```sh
gnome-extensions prefs tvmode@nainemom.github.io
```

| Setting    | Default                      | What it does                               |
| ---------- | ---------------------------- | ------------------------------------------ |
| Intro text | `TV Mode`                    | Text under the TV logo on the intro screen |
| Home menu  | `XF86HomePage` (remote Home) | Opens the Home menu (see above)            |

## Development

The extension is written in TypeScript under [src/](src/) and compiled into `dist/`, which is the folder GNOME Shell loads.

| Command                    | What it does                                                                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `npm run build`            | Compile into `dist/`                                                                                                               |
| `npm run dev`              | Run a nested GNOME Shell with the extension. `r` rebuilds and reloads, `q` quits. `NESTED_SIZE=1920x1080` sets the window size.    |
| `npm run check`            | Type check, lint and unit tests                                                                                                    |
| `npm run test:integration` | Run the extension in real GNOME Shell 46–51, in containers (Docker, or `CONTAINER=podman`)                                         |
| `npm run test:shexli`      | Check the built extension with [shexli](https://pypi.org/project/shexli/), the extensions.gnome.org review linter (needs Python 3) |
| `npm run package`          | Build the zip for extensions.gnome.org into `build/`                                                                               |
| `npm run format`           | Format the code with Biome                                                                                                         |

Project layout:

- [src/extension.ts](src/extension.ts): entry point and the Quick Settings toggle
- [src/prefs.ts](src/prefs.ts): the settings window
- [src/ui/](src/ui/): home screen, tiles, window handling, intro and Shell tweaks
- [src/lib/](src/lib/): pure helpers, covered by the unit tests
- [schemas/](schemas/): GSettings schema
- [tests/](tests/): unit tests (Vitest) and integration tests

## License

[MIT](LICENSE). The TV symbol in the icon comes from GNOME's Adwaita icon theme (CC-BY-SA 3.0 / LGPL-3.0).
