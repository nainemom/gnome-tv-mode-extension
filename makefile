UUID    = tvmode@nainemom.github.io
EXT_DIR = $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
BUILD   = build
ZIP     = $(BUILD)/$(UUID).shell-extension.zip
# Size of the nested session's window
NESTED_SIZE ?= 1600x900

SHELL := /bin/bash
.ONESHELL:
.SHELLFLAGS := -euo pipefail -c
.PHONY: dev install remove pack clean

# Nested GNOME Shell with this extension enabled. Press "r" to restart it
# with the latest file changes, "q" to quit.
dev:
	@glib-compile-schemas schemas/
	tmp=$$(mktemp -d)
	mkdir -p "$$tmp/data/gnome-shell/extensions" "$$tmp/config"
	ln -s "$(CURDIR)" "$$tmp/data/gnome-shell/extensions/$(UUID)"
	# Isolated settings (so enabling here doesn't touch the host session).
	# The temp dir becomes the user data dir, which GNOME Shell searches first,
	# so the project always wins over any installed copy in ~/.local; the real
	# ~/.local/share is kept as a fallback data dir for apps, icons, etc.
	export XDG_CONFIG_HOME="$$tmp/config"
	export XDG_DATA_DIRS="$${XDG_DATA_HOME:-$$HOME/.local/share}:$${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"
	export XDG_DATA_HOME="$$tmp/data"
	export MUTTER_DEBUG_DUMMY_MODE_SPECS="$(NESTED_SIZE)"
	# Private runtime dir: otherwise the private bus's desktop portal clashes
	# with the host's (/run/user/UID/doc) and hangs, and every GTK app then
	# waits ~25s for it before opening.
	host_display="$${DISPLAY:-}"
	host_wayland="$${XDG_RUNTIME_DIR:-/run/user/$$(id -u)}/$${WAYLAND_DISPLAY:-wayland-0}"
	export XDG_RUNTIME_DIR="$$tmp/run"
	mkdir -m 700 "$$XDG_RUNTIME_DIR"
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
	gsettings set org.gnome.shell enabled-extensions "['$(UUID)']"
	pid=
	start() { DISPLAY="$$host_display" WAYLAND_DISPLAY="$$host_wayland" gnome-shell --nested --wayland & pid=$$!; }
	stop() { [ -n "$$pid" ] && kill "$$pid" 2>/dev/null && wait "$$pid" 2>/dev/null || true; pid=; }
	trap 'stop; kill $$dbus_pid 2>/dev/null || true; rm -rf "$$tmp"' EXIT
	start
	echo ">>> nested shell running — press r to reload, q to quit"
	while read -rsn1 key; do
		case "$$key" in
			r|R) echo ">>> reloading..."; stop; start ;;
			q|Q) break ;;
		esac
	done

pack:
	@glib-compile-schemas schemas/
	mkdir -p $(BUILD)
	gnome-extensions pack --force --out-dir=$(BUILD) .

# Install into the current session. On Wayland the running shell only
# picks up a newly installed extension after you log out and back in.
install: pack
	@gnome-extensions install --force $(ZIP)
	if gnome-extensions enable $(UUID) 2>/dev/null; then
		echo "Installed and enabled $(UUID)."
	else
		cur=$$(gsettings get org.gnome.shell enabled-extensions)
		case "$$cur" in
			*"'$(UUID)'"*) ;;
			"@as []"|"[]") gsettings set org.gnome.shell enabled-extensions "['$(UUID)']" ;;
			*) gsettings set org.gnome.shell enabled-extensions "$${cur%]}, '$(UUID)']" ;;
		esac
		echo "Installed $(UUID). Log out and back in to activate it."
	fi

remove:
	@gnome-extensions disable $(UUID) 2>/dev/null || true
	gnome-extensions uninstall $(UUID) 2>/dev/null || rm -rf "$(EXT_DIR)"
	echo "Removed $(UUID)."

clean:
	@rm -rf $(BUILD)
