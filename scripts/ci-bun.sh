#!/usr/bin/env bash
# Pinned build tool for document viewers and native package signing. This
# directory belongs to the CI job and is never copied into the application.
set -euo pipefail
case "$(uname -sm)" in
  'Linux x86_64')
    target=linux-x64
    sha=0f8d9d2902aa10918627b102487905f0157633f9d33fa6493ebd69d698772c7a3bf51e163e270b4437b077d3bbc8b467131131366af4df761e6d613c20d1c03e
    ;;
  'Darwin arm64')
    target=darwin-aarch64
    sha=e13c4061909f55871b8d62d20894079d21f2e8c3be5dc55eca7b60b8a6225197ee62c40055bdccd2eacb6f87ba1a4528b0beabde17db654c2f8ca4e21b7b8d35
    ;;
  *) echo "Unsupported build machine" >&2; exit 1 ;;
esac
version=1.5.0
dir=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/tot-bun.XXXXXXXX")
curl -fsSL --retry 3 "https://registry.npmjs.org/@oven/bun-$target/-/bun-$target-$version.tgz" -o "$dir/bun.tgz"
if [[ "$target" == linux-* ]]; then
  echo "$sha  $dir/bun.tgz" | sha512sum -c -
else
  echo "$sha  $dir/bun.tgz" | shasum -a 512 -c -
fi
tar -xzf "$dir/bun.tgz" -C "$dir" package/bin/bun
export PATH="$dir/package/bin:$PATH"
test "$(bun --version)" = "$version"
if [[ -n "${GITHUB_PATH:-}" ]]; then echo "$dir/package/bin" >> "$GITHUB_PATH"; fi
if [[ $# -gt 0 ]]; then exec "$@"; fi
