#!/bin/bash
# Runs inside a test container (see run.sh): starts a headless GNOME Shell
# with TV mode and the test runner extension enabled. The runner tests TV
# mode from inside the shell, writes the results and quits the shell.
#
#   /ext     the built extension (dist/)
#   /runner  the built test runner extension and its helper apps
set -euo pipefail

UUID=tvmode@nainemom.github.io
RUNNER_UUID=tvmode-test-runner@nainemom.github.io
TIMEOUT=${TEST_TIMEOUT:-240}

export HOME=/tmp/home
export XDG_RUNTIME_DIR=/tmp/runtime
export XDG_DATA_HOME=$HOME/.local/share
export XDG_CONFIG_HOME=$HOME/.config
export TVMODE_TEST_RESULTS=/tmp/results.json
export TVMODE_TEST_HELPERS=/runner/helpers
export NO_AT_BRIDGE=1
export GTK_A11Y=none
export LIBGL_ALWAYS_SOFTWARE=1
mkdir -p "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME/gnome-shell/extensions" "$XDG_DATA_HOME/applications"
chmod 700 "$XDG_RUNTIME_DIR"
# No systemd-logind here: without this (empty) dir GNOME Shell uses its
# dummy login manager instead of asking logind on a system bus.
rmdir /run/systemd/seats 2>/dev/null || true
# A system bus, which parts of the shell connect to unconditionally.
mkdir -p /run/dbus
dbus-uuidgen --ensure
dbus-daemon --system --fork
# Xwayland's socket dir (mutter refuses to start without it).
mkdir -p /tmp/.X11-unix
chmod 1777 /tmp/.X11-unix

cp -r /ext "$XDG_DATA_HOME/gnome-shell/extensions/$UUID"
cp -r /runner/extension "$XDG_DATA_HOME/gnome-shell/extensions/$RUNNER_UUID"
# Apps the tests open from the home screen.
for app in /runner/helpers/*.desktop; do
    sed "s|@HELPERS@|/runner/helpers|g" "$app" > "$XDG_DATA_HOME/applications/$(basename "$app")"
done

args=(--headless --virtual-monitor 1280x720)
# --wayland is the default (and gone) since GNOME 49.
if gnome-shell --help 2>&1 | grep -q -- '--wayland '; then
    args+=(--wayland)
fi

echo ">>> $(gnome-shell --version)"
dbus-run-session -- bash -c "
    gsettings set org.gnome.shell disable-user-extensions false
    gsettings set org.gnome.shell enabled-extensions \"['$UUID', '$RUNNER_UUID']\"
    gsettings set org.gnome.desktop.wm.preferences button-layout 'appmenu:minimize,close'
    exec timeout $TIMEOUT gnome-shell ${args[*]}
" > /tmp/shell.log 2>&1 || true

status=0
if [ ! -s "$TVMODE_TEST_RESULTS" ]; then
    echo "!!! no test results: the shell crashed, hung or never ran the tests"
    status=1
else
    gjs -m /runner/report.js "$TVMODE_TEST_RESULTS" || status=1
fi

# JS errors and warnings logged by the shell (signal handlers, idle
# callbacks...) or the Extensions app (prefs) fail the run even when every
# test passed. Other services' logs (the container lacks parts of a real
# session) don't count.
if grep -nE '^\((gnome-shell|org\.gnome\.Shell\.Extensions):[0-9]+\): Gjs(-Console-[A-Z]+| *-[A-Z]+ \*\*: [0-9:.]+: JS )|\[tvmode\]|Extension tvmode' /tmp/shell.log; then
    echo "!!! the shell logged errors (above)"
    status=1
fi
if [ "$status" -ne 0 ] || [ -n "${TEST_VERBOSE:-}" ]; then
    echo "----- shell log -----"
    cat /tmp/shell.log
fi
exit $status
