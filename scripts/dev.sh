#!/bin/bash
# Nested GNOME Shell with this extension (dist/) enabled. Press "r" to
# rebuild and restart it with the latest changes, "q" to quit.
# Run through `npm run dev`, which builds first.
#
# NESTED_SIZE sets the nested window's size (default 1600x900).
set -euo pipefail
cd "$(dirname "$0")/.."

UUID=tvmode@nainemom.github.io
ROOT=$(pwd)

tmp=$(mktemp -d)
mkdir -p "$tmp/data/gnome-shell/extensions" "$tmp/config"
ln -s "$ROOT/dist" "$tmp/data/gnome-shell/extensions/$UUID"
# Isolated settings (so enabling here doesn't touch the host session).
# The temp dir becomes the user data dir, which GNOME Shell searches first,
# so the project always wins over any installed copy in ~/.local; the real
# ~/.local/share is kept as a fallback data dir for apps, icons, etc.
export XDG_CONFIG_HOME="$tmp/config"
export XDG_DATA_DIRS="${XDG_DATA_HOME:-$HOME/.local/share}:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"
export XDG_DATA_HOME="$tmp/data"
export MUTTER_DEBUG_DUMMY_MODE_SPECS="${NESTED_SIZE:-1600x900}"
# Private runtime dir: otherwise the private bus's desktop portal clashes
# with the host's (/run/user/UID/doc) and hangs, and every GTK app then
# waits ~25s for it before opening.
host_display="${DISPLAY:-}"
host_wayland="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/${WAYLAND_DISPLAY:-wayland-0}"
export XDG_RUNTIME_DIR="$tmp/run"
mkdir -m 700 "$XDG_RUNTIME_DIR"
# Apps (also ones D-Bus starts) must connect to the nested shell, whose
# socket is wayland-0 in the fresh runtime dir; only the nested shell
# itself gets the host displays (its window opens there).
export WAYLAND_DISPLAY=wayland-0
unset DISPLAY
# Private session bus, started after the env above so dconf and every
# D-Bus-activated app inherit it
read -r DBUS_SESSION_BUS_ADDRESS dbus_pid < <(dbus-daemon --session --fork --print-address=1 --print-pid=1 | paste -sd' ')
export DBUS_SESSION_BUS_ADDRESS
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell enabled-extensions "['$UUID']"

pid=
start() { DISPLAY="$host_display" WAYLAND_DISPLAY="$host_wayland" gnome-shell --nested --wayland & pid=$!; }
stop() { [ -n "$pid" ] && kill "$pid" 2>/dev/null && wait "$pid" 2>/dev/null || true; pid=; }
trap 'stop; kill $dbus_pid 2>/dev/null || true; rm -rf "$tmp"' EXIT

start
echo ">>> nested shell running — press r to rebuild and reload, q to quit"
while read -rsn1 key; do
    case "$key" in
        r|R) echo ">>> reloading..."; stop; (cd "$ROOT" && npm run -s build) || true; start ;;
        q|Q) break ;;
    esac
done
