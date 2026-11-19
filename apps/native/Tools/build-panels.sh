#!/bin/sh
set -eu
repo=$(cd "$(dirname "$0")/../../.." && pwd)
dest=${1:?Pass the panel output directory}
mkdir -p "$dest"
dest=$(cd "$dest" && pwd)
if [ -n "${TOT_IOS_PREBUILT_PANELS:-}" ]; then
  cp -R "$TOT_IOS_PREBUILT_PANELS/." "$dest/"
else
  cd "$repo"
  if ! command -v node >/dev/null || [ ! -x node_modules/.bin/vite ]; then
    echo "Build the iPhone panels from the repository root with apps/native/Tools/build-panels.sh, or make Node and the project's locked dependencies available to Xcode." >&2
    exit 1
  fi
  node_modules/.bin/vite build --config apps/native/Panels/vite.config.ts --outDir "$dest"
  cp apps/native/Panels/index.html "$dest/"
  mkdir -p "$dest/assets"
  cp -R public/assets/brands "$dest/assets/"
  cp public/assets/inter-latin.woff2 public/assets/Inter-LICENSE.txt public/assets/tot-marble.png "$dest/assets/"
fi
for asset in index.html panel.js panel.css themes.json draft.js orb.js limits.js thread.js; do test -s "$dest/$asset"; done
