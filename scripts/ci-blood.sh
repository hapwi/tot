#!/usr/bin/env bash
# CI-only toolchain, scoped to the runner's temporary directory.
set -euo pipefail
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) target=linux-x86_64; sha=0c5e90877eda2a174500dbe02f37b35b0c5e771a7e60919b3eb42cb517fd7e84 ;;
  Darwin-arm64) target=macos-arm64; sha=d480f13c805a11a829297fd5dcc9cb0cef71fbcbbacae87725dd3edaabdbe566 ;;
  *) echo "Unsupported Blood target" >&2; exit 1 ;;
esac
dir=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/tot-blood.XXXXXXXX")
curl -fsSL --retry 3 "https://github.com/anomalyco/blood/releases/download/v0.0.25/blood-0.0.25-$target.tar.gz" -o "$dir/compiler.tar.gz"
echo "$sha  $dir/compiler.tar.gz" | shasum -a 256 -c -
tar -xzf "$dir/compiler.tar.gz" -C "$dir"
compiler=$(find "$dir" -type f -name blood -print)
test -x "$compiler"
export PATH="$(dirname "$compiler"):$PATH"
blood --version | grep -Eq '^blood 0\.0\.25( |$)'
scripts/tot deps
if [[ -n "${GITHUB_PATH:-}" ]]; then dirname "$compiler" >> "$GITHUB_PATH"; fi
if [[ $# -gt 0 ]]; then exec "$@"; fi
