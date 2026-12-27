#!/bin/sh
# Exercise private access, host links and import in a loopback-only Linux namespace.
set -eu
umask 077
if [ "$#" != 1 ] || [ ! -x "$1" ] || [ ! -f "$1" ]; then
    echo "Usage: $0 /path/to/tot-host" >&2
    exit 2
fi
host=$(realpath "$1")
relay=$(command -v "${TOT_TEST_SOCAT:-socat}") || { echo "socat is required" >&2; exit 1; }
fixtures=$(CDPATH= cd -- "$(dirname "$0")/../blood-fixtures" && pwd -P)
mkdir -p "${TMPDIR:-$HOME/.cache}"
scratch=$(mktemp -d "${TMPDIR:-$HOME/.cache}/tn.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
cp "$fixtures/package.blood" "$fixtures/fixture_io.blood" "$fixtures"/network_*.blood "$fixtures"/private_*.blood "$scratch/"
cd "$scratch"
unset BLOOD_DB BLOOD_DAEMON BLOOD_TARGET
export TMPDIR="$scratch"
blood build --dev network_peer.main -o "$scratch/network_peer"
unshare -rn sh -ec 'ip link set lo up; exec "$@"' sh \
    env -i "HOME=$HOME" "PATH=$PATH" "TMPDIR=$scratch" "TOT_TEST_HOST=$host" \
    "TOT_TEST_NETWORK_PEER=$scratch/network_peer" "TOT_TEST_SOCAT=$relay" \
    BLOOD_NO_VERDICT_CACHE=1 blood test -k 'private network' --timeout 85 --show-output
