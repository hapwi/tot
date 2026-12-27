#!/bin/sh
# Keep the fixture compiler store and every test home out of the checkout.
set -eu
umask 077
root=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd -P)
fixtures="$root/backend/blood-fixtures"
mkdir -p "${TMPDIR:-$HOME/.cache}"
scratch=$(mktemp -d "${TMPDIR:-$HOME/.cache}/tp.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
# macOS TMPDIR commonly starts with the /var symlink. Give both SQLite
# and the host the physical path used after changing working directories.
scratch=$(cd "$scratch" && pwd -P)
export TMPDIR="$scratch"
unset BLOOD_DB BLOOD_DAEMON BLOOD_TARGET
cp "$fixtures/package.blood" "$fixtures/fixture_io.blood" "$fixtures/packaging_tests.blood" "$scratch/"
usage() {
    echo "Usage: $0 service BUNDLE | archive ARTIFACT | desktop ARTIFACT | upgrade BUNDLE" >&2
    exit 2
}
case ${1:-} in
    service|desktop|archive|upgrade) [ "$#" = 2 ] || usage ;;
    *) usage ;;
esac
input=$(realpath "$2")
case $1 in
    service|desktop)
        if [ -n "${TOT_TEST_WORKER:-}" ]; then
            worker=$(realpath "$TOT_TEST_WORKER")
        else
            cp "$fixtures"/worker_*.blood "$scratch/"
            worker="$scratch/worker_fixture"
            (cd "$scratch" && blood build --dev worker_fixture.main -o "$worker")
        fi
        test -x "$worker"
        relay=$(command -v socat) || { echo "socat is required" >&2; exit 1; }
        if [ "$1" = service ]; then
            case_name="packaged service lifecycle"
            set -- "TOT_TEST_BUNDLE=$input" "TOT_TEST_WORKER=$worker" "TOT_TEST_SOCAT=$relay" "TOT_TEST_UPGRADE=$fixtures/upgrade"
        else
            case_name="packaged desktop archive"
            set -- "TOT_TEST_HOME=$scratch/h" "TOT_TEST_ARTIFACT=$input" "TOT_TEST_WORKER=$worker" "TOT_TEST_SOCAT=$relay"
        fi ;;
    archive)
        case_name="packaged archive integrity"
        set -- "TOT_TEST_ARTIFACT=$input" ;;
    upgrade)
        case_name="packaged upgrade and rollback"
        if [ -n "${TOT_TEST_STRICT_CODEX:-}" ]; then
            peer=$(realpath "$TOT_TEST_STRICT_CODEX")
        else
            cp "$fixtures/strict_codex.blood" "$scratch/"
            peer="$scratch/strict_codex"
            (cd "$scratch" && blood build --dev strict_codex.main -o "$peer")
        fi
        test -x "$peer" || usage
        set -- "TOT_TEST_BUNDLE=$input" "TOT_TEST_UPGRADE=$fixtures/upgrade" "TOT_TEST_STRICT_CODEX=$peer" ;;
esac
# Resolve the independent SQLite CLI before tests restrict child PATH.
if [ "$case_name" != "packaged archive integrity" ]; then
    sqlite=$(command -v sqlite3)
    echo "Fixture SQLite: $sqlite ($("$sqlite" --version))" >&2
    set -- "TOT_TEST_SQLITE=$sqlite" "$@"
fi
cd "$scratch"
set -- env -i "HOME=$HOME" "PATH=$PATH" "TMPDIR=$TMPDIR" "$@" \
    blood test --dev packaging_tests.blood -k "$case_name" --timeout 240 --show-output
case $case_name in
    "packaged desktop archive"|"packaged upgrade and rollback")
        unshare -rn sh -ec 'ip link set lo up; exec "$@"' sh "$@" ;;
    *) "$@" ;;
esac
