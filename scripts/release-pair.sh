#!/usr/bin/env bash
# Linux owns the draft and GitHub credentials. Only the Mac sees Apple's keys.
set -euo pipefail
cd "$(dirname "$0")/.."
linux="$HOME/tot-release-src-linux"
mac=${TOT_RELEASE_MAC:-mac}
[[ $mac =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || exit 2
export PATH="$HOME/.cache/tot-release-tools/go1.27.3/bin:$HOME/.vite-plus/bin:$HOME/.cargo/bin:$PATH"
remote() { ssh -o BatchMode=yes -o ConnectTimeout=10 "$mac" "$@"; }
die() { echo "$*" >&2; exit 1; }
case "${1:-}" in
  --check) [[ $# == 1 ]] || exit 2 ;;
  --publish) [[ $# == 3 && $2 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $3 =~ ^[0-9a-f]{40}$ ]] || exit 2 ;;
  *) die "Use --check or --publish VERSION FULL_MAIN_SHA." ;;
esac
[[ $(uname -sm) == "Linux x86_64" && -d "$linux/.git" && -z ${GITHUB_ACTIONS:-} ]] || die "Use the Linux release builder."
for tool in bun blood cargo gh ssh rsync flock; do command -v "$tool" >/dev/null; done
go version | grep -q 'go1\.27\.3 '
bun --version | grep -Fx '1.5.0'
blood --version | grep -Eq '^blood 0\.0\.25( |$)'
for repo in tot tot-releases; do
  [[ $(gh api "repos/hapwi/$repo" --jq '.permissions.push') == true ]] || die "Missing push access to $repo."
done
[[ $(gh api repos/hapwi/tot-releases --jq .visibility) == public ]] || die "Check public downloads visibility."
builder_check='
  test -z "$(git status --porcelain)"
  git remote get-url origin | grep -Eq "^(https://github.com/|git@github.com:)hapwi/tot(\.git)?$"
'
(cd "$linux"; bash -ec "$builder_check")
mac_env='
  set -euo pipefail
  export PATH="$HOME/Library/Caches/tot-release-tools/go1.27.3/bin:$HOME/.vite-plus/bin:$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"
  cd "$HOME/tot-release-src"
  source "$HOME/.private_keys/tot-signing/signing.env"
'
remote bash -s <<CHECK
$mac_env
$builder_check
test "\$(uname -sm)" = "Darwin arm64"
for tool in bun blood cargo cmake rsync codesign xcrun; do command -v "\$tool" >/dev/null; done
go version | grep -q 'go1\.27\.3 '
bun --version | grep -Fx '1.5.0'
blood --version | grep -Eq '^blood 0\.0\.25( |$)'
test -r "\$TOT_NOTARY_KEY"
security find-identity -v -p codesigning | grep -F "\$TOT_MAC_SIGN_IDENTITY" >/dev/null
xcrun notarytool history --key "\$TOT_NOTARY_KEY" --key-id "\$TOT_NOTARY_KEY_ID" --issuer "\$TOT_NOTARY_ISSUER" --output-format json >/dev/null
CHECK
echo "Both builders, GitHub permissions, Developer ID and Apple authentication checked."
[[ $1 == --publish ]] || exit 0
version=$2
sha=$3
exec 9>"$linux/.git/tot-release-pair.lock"
flock -n 9 || die "Another local release is in progress."
git fetch --quiet origin main
[[ $(git rev-parse HEAD) == "$sha" && $(git rev-parse refs/heads/main) == "$sha" &&
   $(git rev-parse origin/main) == "$sha" && $(bun -p 'require("./package.json").version') == "$version" &&
   -z $(git status --porcelain) ]] || die "Use the clean merged main commit with the matching version."
git -C "$linux" fetch --quiet origin main
git -C "$linux" switch --detach "$sha"
release() { (cd "$linux"; bun scripts/release-local.ts "$1" "$version" "$sha" "${@:2}"); }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
base=$(remote 'cd ~/tot-release-src && git rev-parse HEAD')
refs=(refs/heads/main)
if [[ $base != "$sha" && $base =~ ^[a-f0-9]{40}$ ]] && git merge-base --is-ancestor "$base" "$sha"; then refs+=("^$base"); fi
git bundle create "$tmp/source.bundle" "${refs[@]}"
bundle="Library/Caches/tot-release-tools/tot-source-$sha.bundle"
rsync -a "$tmp/source.bundle" "$mac:$bundle"
# A receipt permits a retry after a network failure. Upload revalidates all hashes and the source commit.
remote bash -s <<BUILD &
$mac_env
export TOT_LOCAL_SOURCE_BUNDLE="\$HOME/$bundle"
git bundle verify "\$TOT_LOCAL_SOURCE_BUNDLE"
git fetch "\$TOT_LOCAL_SOURCE_BUNDLE" refs/heads/main
test "\$(git rev-parse FETCH_HEAD)" = "$sha"
git switch --detach "$sha"
if ! test -f out/install/darwin-arm64/Tot-$version-darwin-arm64.local-build.json; then
  bun install --frozen-lockfile --ignore-scripts
  # On a low-space cold build, drop only this run's temporary Cargo target
  # before signing and DMG creation. Keep existing compiler caches intact.
  if [[ ! -d out/rune && \$(df -Pk . | awk 'END {print \$4}') -lt 5242880 ]]; then
    export TOT_RELEASE_SCRATCH_CARGO=1
  fi
  bun scripts/release-local.ts build "$version" "$sha"
fi
BUILD
mac_pid=$!
# Only upload verified files to the private draft. Always join the Mac
# builder before releasing the lock, including on Linux or network failure.
upload_linux() {
  if [[ ! -f "$linux/out/install/linux-x64/Tot-$version-linux-x64.local-build.json" ]]; then
    (cd "$linux" && bun install --frozen-lockfile --ignore-scripts && release build) || return 1
  fi
  draft=$(release prepare | tee /dev/stderr | tail -1) || return 1
  [[ $draft =~ ^[1-9][0-9]*$ ]] || return 1
  echo "Uploading verified Linux artifacts at ${SECONDS}s."
  release upload "$draft" linux-x64
}
linux_ok=0
upload_linux && linux_ok=1
wait "$mac_pid" || die "Mac build failed. Any partial draft remains unpublished."
[[ $linux_ok == 1 ]] || die "Linux build or upload failed. Any partial draft remains unpublished."
echo "Both builds verified and Linux upload complete at ${SECONDS}s."
mkdir -p "$linux/out/install/darwin-arm64"
rsync -a "$mac:tot-release-src/out/install/darwin-arm64/Tot-$version-darwin-arm64.*" "$linux/out/install/darwin-arm64/"
release upload "$draft" darwin-arm64
echo "Publishing verified builds at ${SECONDS}s."
release publish "$draft"
echo "Published at ${SECONDS}s."
rsync -a "$linux/out/install/publication-v$version.json" "$mac:tot-release-src/out/install/" ||
  echo "Published, but copy the publication receipt to the Mac for later cleanup." >&2
