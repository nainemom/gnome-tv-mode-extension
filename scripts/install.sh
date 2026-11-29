#!/bin/bash
# Installs the packed extension into the current session (run through
# `npm run extension:install`, which packs first). On Wayland the running
# shell only picks up a newly installed extension after you log out and
# back in.
set -euo pipefail
cd "$(dirname "$0")/.."

UUID=tvmode@nainemom.github.io

gnome-extensions install --force "build/$UUID.shell-extension.zip"
if gnome-extensions enable "$UUID" 2>/dev/null; then
    echo "Installed and enabled $UUID."
else
    cur=$(gsettings get org.gnome.shell enabled-extensions)
    case "$cur" in
        *"'$UUID'"*) ;;
        "@as []"|"[]") gsettings set org.gnome.shell enabled-extensions "['$UUID']" ;;
        *) gsettings set org.gnome.shell enabled-extensions "${cur%]}, '$UUID']" ;;
    esac
    echo "Installed $UUID. Log out and back in to activate it."
fi
