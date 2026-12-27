#!/usr/bin/env bash
# CI-only toolchain, scoped to the runner's temporary directory.
set -euo pipefail
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) target=linux-x86_64; sha=f2189452575967f00d754e8a9c67dc6a915f9d8e8110b65514dcf52547e20b7b ;;
  Darwin-arm64) target=macos-arm64; sha=c25990eff1787df0a1be04a66173f5f46c32d0c9c90766ec3b28a70d6f17d5c4 ;;
  *) echo "Unsupported Blood target" >&2; exit 1 ;;
esac
dir=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/tot-blood.XXXXXXXX")
curl -fsSL --retry 3 "https://github.com/anomalyco/blood/releases/download/v0.0.22/blood-0.0.22-$target.tar.gz" -o "$dir/compiler.tar.gz"
echo "$sha  $dir/compiler.tar.gz" | shasum -a 256 -c -
tar -xzf "$dir/compiler.tar.gz" -C "$dir"
compiler=$(find "$dir" -type f -name blood -print)
test -x "$compiler"
export PATH="$(dirname "$compiler"):$PATH"
blood --version | grep '^blood 0\.0\.22 '
scripts/tot deps
if [[ -n "${GITHUB_PATH:-}" ]]; then dirname "$compiler" >> "$GITHUB_PATH"; fi
if [[ $# -gt 0 ]]; then exec "$@"; fi
