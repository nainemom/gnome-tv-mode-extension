#!/bin/sh
# Installs a headless GNOME Shell and what the integration tests need,
# on Debian/Ubuntu (apt) or Fedora/CentOS (dnf) images.
set -eu
if command -v apt-get >/dev/null; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y --no-install-recommends \
        gnome-shell gnome-shell-common gjs dbus dbus-x11 xwayland \
        libgl1-mesa-dri mesa-vulkan-drivers libglib2.0-bin \
        gir1.2-gtk-4.0 gir1.2-adw-1 gsettings-desktop-schemas \
        adwaita-icon-theme fonts-cantarell x11-utils
    rm -rf /var/lib/apt/lists/*
else
    if grep -q '^ID=.centos' /etc/os-release; then
        dnf install -y dnf-plugins-core epel-release || true
        dnf config-manager --set-enabled crb || true
    fi
    dnf install -y --setopt=install_weak_deps=False \
        gnome-shell gjs dbus-daemon dbus-tools xorg-x11-server-Xwayland \
        mesa-dri-drivers mesa-vulkan-drivers glib2 \
        gtk4 libadwaita gsettings-desktop-schemas \
        adwaita-icon-theme xprop
    dnf clean all
fi
