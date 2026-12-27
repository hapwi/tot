#!/bin/sh
# Run the dialog cases one at a time, each with its own host and loopback network.
set -eu
umask 077
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ] || [ ! -f "$1" ] || [ ! -x "$1" ]; then
    echo "Usage: $0 HOST [groups|personas|routines]" >&2
    exit 2
fi
case ${2:-all} in
    all) cases="groups personas routines" ;;
    groups|personas|routines) cases=$2 ;;
    *) echo "Unknown dialog case: $2" >&2; exit 2 ;;
esac
host=$(realpath "$1")
fixtures=$(CDPATH= cd -- "$(dirname "$0")/../blood-fixtures" && pwd -P)
mkdir -p "${TMPDIR:-$HOME/.cache}"
scratch=$(mktemp -d "${TMPDIR:-$HOME/.cache}/td.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
cp "$fixtures/package.blood" "$fixtures/fixture_io.blood" "$fixtures/strict_codex.blood" "$fixtures/dialog_tests.blood" "$scratch/"
cd "$scratch"
unset BLOOD_DB BLOOD_DAEMON BLOOD_TARGET
export TMPDIR="$scratch"
blood build --dev strict_codex.main -o "$scratch/strict_codex"
for name in $cases; do
    unshare -rn sh -ec 'ip link set lo up; exec "$@"' sh \
        env -i "HOME=$HOME" "PATH=$PATH" "TMPDIR=$scratch" "TOT_TEST_HOST=$host" \
        "TOT_TEST_STRICT_CODEX=$scratch/strict_codex" BLOOD_NO_VERDICT_CACHE=1 \
        blood test --dev dialog_tests.blood -k "offline $name" --timeout 150 --show-output
done
