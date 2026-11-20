#!/bin/sh
set -eu
repo=$(cd "$(dirname "$0")/../../.." && pwd)
dest=${1:?Pass the native resource output directory}
mkdir -p "$dest"
dest=$(cd "$dest" && pwd)
assets='themes.json draft.js limits.js orb.js thread.js'
source_dir=${TOT_IOS_PREBUILT_PANELS:-${DERIVED_FILE_DIR:-$dest}}
mkdir -p "$source_dir"
if [ -z "${TOT_IOS_PREBUILT_PANELS:-}" ]; then
  node "$repo/apps/native/Panels/build.ts" "$source_dir"
fi
for asset in $assets; do
  test -s "$source_dir/$asset"
  if [ "$source_dir" != "$dest" ]; then cp "$source_dir/$asset" "$dest/$asset"; fi
done
if [ -n "${PLATFORM_NAME:-}" ]; then
  bundle="$dest/BrandMarks.bundle"
  mkdir -p "$bundle"
  xcrun actool "$source_dir/BrandMarks.xcassets" --compile "$bundle" \
    --platform "$PLATFORM_NAME" --minimum-deployment-target "$IPHONEOS_DEPLOYMENT_TARGET" \
    --target-device iphone --target-device ipad
  /usr/bin/plutil -create xml1 "$bundle/Info.plist"
  /usr/bin/plutil -insert CFBundleIdentifier -string dev.tot.brandmarks "$bundle/Info.plist"
  /usr/bin/plutil -insert CFBundlePackageType -string BNDL "$bundle/Info.plist"
elif [ "$source_dir" != "$dest" ]; then
  cp -R "$source_dir/BrandMarks.xcassets/." "$dest/BrandMarks.xcassets"
fi
