#!/bin/bash
# Runs shexli, the static analyzer extensions.gnome.org reviewers use, on
# the built extension, and fails on any finding not allowed in check.py.
# Run through `npm run test:shexli`, which builds dist/ first.
set -euo pipefail
cd "$(dirname "$0")/../.."

uuid=$(python3 -I -c 'import json; print(json.load(open("metadata.json"))["uuid"])')
venv=build/shexli/venv
pkg=build/shexli/$uuid

if [ ! -x "$venv/bin/shexli" ]; then
    python3 -m venv "$venv"
fi
"$venv/bin/pip" install --quiet --disable-pip-version-check -U shexli

# What `gnome-extensions pack` ships: dist/ without the compiled schemas
# (GNOME 44+ compiles them on install).
rm -rf "$pkg"
cp -r dist "$pkg"
rm -f "$pkg/schemas/gschemas.compiled"

# shexli exits 0 even when it finds problems: check.py decides.
"$venv/bin/shexli" --format json "$PWD/$pkg" | python3 -I tests/shexli/check.py "$PWD/$pkg"
