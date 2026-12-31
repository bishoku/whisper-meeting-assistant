#!/bin/bash
# Build from the exact app that passed the offline model check.
set -euo pipefail
app="${1:?path to app}"
output="${2:?path to DMG}"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
ditto "$app" "$stage/$(basename "$app")"
ln -s /Applications "$stage/Applications"
hdiutil create -volname "Whisper Meeting Assistant" -srcfolder "$stage" -fs HFS+ -format UDZO "$output"
hdiutil verify "$output"
