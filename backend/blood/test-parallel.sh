#!/bin/sh
# Test app connections and updates against offline peers, never installed services.
set -eu
umask 077
if [ "$#" != 1 ] || [ ! -f "$1" ] || [ ! -x "$1" ]; then
    echo "Usage: $0 HOST" >&2
    exit 2
fi
host=$(realpath "$1")
fixtures=$(CDPATH= cd -- "$(dirname "$0")/../blood-fixtures" && pwd -P)
mkdir -p "${TMPDIR:-$HOME/.cache}"
scratch=$(mktemp -d "${TMPDIR:-$HOME/.cache}/tp.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
cp "$fixtures/package.blood" "$fixtures/fixture_io.blood" "$fixtures/network_support_tests.blood" \
    "$fixtures/parallel_peer.blood" "$fixtures/parallel_tests.blood" "$scratch/"
cd "$scratch"
unset BLOOD_DB BLOOD_DAEMON BLOOD_TARGET
export TMPDIR="$scratch"
blood build --dev parallel_peer.main -o "$scratch/parallel_peer"
unshare -rn sh -ec 'ip link set lo up; exec "$@"' sh \
    env -i "HOME=$HOME" "PATH=$PATH" "TMPDIR=$scratch" "TOT_TEST_HOST=$host" \
    "TOT_TEST_PARALLEL_PEER=$scratch/parallel_peer" BLOOD_NO_VERDICT_CACHE=1 \
    blood test --dev parallel_tests.blood --timeout 100 --show-output
