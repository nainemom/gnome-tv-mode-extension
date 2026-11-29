#!/bin/bash
# Compiles the extension into dist/ (the folder GNOME Shell loads), and the
# integration test runner into build/test/. Run through `npm run build`,
# which puts node_modules/.bin on PATH.
set -euo pipefail
cd "$(dirname "$0")/.."

rm -rf dist build/test
tsc -p tsconfig.json
cp metadata.json stylesheet.css dist/
mkdir -p dist/schemas
cp schemas/*.gschema.xml dist/schemas/
glib-compile-schemas dist/schemas/

tsc -p tests/integration/tsconfig.json
cp tests/integration/extension/metadata.json build/test/extension/
cp tests/integration/helpers/*.desktop build/test/helpers/
