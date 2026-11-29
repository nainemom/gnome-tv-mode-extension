#!/bin/bash
# Integration tests: TV mode in a real (headless) GNOME Shell, once per
# supported version, each in its own container (see ./versions).
#
#   npm run test:integration          every version
#   npm run test:integration -- 48 51 just these
#
# Needs docker (or podman: CONTAINER=podman) and a build (npm run build).
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(cd ../.. && pwd)
ENGINE=${CONTAINER:-docker}

[ -f "$ROOT/dist/extension.js" ] && [ -f "$ROOT/build/test/report.js" ] ||
    { echo "Build first: npm run build" >&2; exit 2; }

mapfile -t entries < <(grep -v '^#' versions | grep .)
wanted=("$@")
failed=()
for entry in "${entries[@]}"; do
    read -r version image <<<"$entry"
    if [ ${#wanted[@]} -gt 0 ] && [[ ! " ${wanted[*]} " == *" $version "* ]]; then
        continue
    fi
    echo "=== GNOME $version ($image)"
    "$ENGINE" build -q --build-arg BASE="$image" -t "tvmode-test:$version" -f Containerfile . >/dev/null
    if "$ENGINE" run --rm --ulimit nofile=65536:65536 \
        -e TEST_VERBOSE="${TEST_VERBOSE:-}" -e LANG=C.UTF-8 \
        -v "$ROOT/dist:/ext:ro" \
        -v "$ROOT/build/test:/runner:ro" \
        -v "$PWD/in-container.sh:/in-container.sh:ro" \
        "tvmode-test:$version" bash /in-container.sh; then
        echo "=== GNOME $version: passed"
    else
        echo "=== GNOME $version: FAILED"
        failed+=("$version")
    fi
done

if [ ${#failed[@]} -gt 0 ]; then
    echo "Failed on GNOME ${failed[*]}"
    exit 1
fi
