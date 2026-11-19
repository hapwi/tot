#!/bin/sh
set -eu
repo=$(cd "$(dirname "$0")/../../.." && pwd)
dest=${1:?Pass the native resource output directory}
mkdir -p "$dest"
dest=$(cd "$dest" && pwd)
assets='themes.json draft.js limits.js orb.js thread.js'
if [ -n "${TOT_IOS_PREBUILT_PANELS:-}" ]; then
  for asset in $assets; do cp "$TOT_IOS_PREBUILT_PANELS/$asset" "$dest/$asset"; done
else
  node "$repo/apps/native/Panels/build.ts" "$dest"
fi
for asset in $assets; do test -s "$dest/$asset"; done
