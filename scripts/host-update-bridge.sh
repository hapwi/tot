#!/bin/sh
set -eu
[ "$1" = "$PWD/scripts/host-install.js" ] || exit 1
if [ -x ../../../MacOS/tot ]; then
  exec ../../../MacOS/tot --upgrade-supervised-host "$@"
fi
exec ../../../tot --upgrade-supervised-host "$@"
