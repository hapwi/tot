#!/bin/sh
set -eu
for arg in "$@"; do
  case "$arg" in
    TOT_IOS_PREBUILT_PANELS=*) exec xcodebuild "$@" ;;
  esac
done
if [ -n "${TOT_IOS_PREBUILT_PANELS:-}" ]; then
  exec xcodebuild "TOT_IOS_PREBUILT_PANELS=$TOT_IOS_PREBUILT_PANELS" "$@"
fi
tools=$(cd "$(dirname "$0")" && pwd -P)
panels=$(mktemp -d "${TMPDIR:-/tmp}/tot-ios-panels.XXXXXXXX")
trap 'rm -rf "$panels"' 0
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
"$tools/build-panels.sh" "$panels"
xcodebuild "TOT_IOS_PREBUILT_PANELS=$panels" "$@"
