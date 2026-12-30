#!/usr/bin/env bash
set -euo pipefail

if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != github-hosted || "${RUNNER_OS:-}" != Linux ]]; then
  echo "This cleanup is only for GitHub-hosted Linux packaging runners." >&2
  exit 1
fi

df -h "$GITHUB_WORKSPACE" /mnt
# Tot's Linux x64 package uses neither Android, .NET, nor GHC. Don't clear
# the runner cache or shared tool directories; Rust, Bun and Go still need them.
workspace_device=$(stat -c %d "$GITHUB_WORKSPACE")
rm_pids=()
for sdk in /usr/local/lib/android /usr/share/dotnet /usr/local/.ghcup; do
  if [[ -d "$sdk" && ! -L "$sdk" && "$(stat -c %d "$sdk")" == "$workspace_device" ]]; then
    sudo rm -rf --one-file-system -- "$sdk" &
    rm_pids+=("$!")
  fi
done

free -m
test ! -e /mnt/tot-build.swap
sudo fallocate -l 4G /mnt/tot-build.swap
sudo chmod 600 /mnt/tot-build.swap
sudo mkswap /mnt/tot-build.swap
sudo swapon /mnt/tot-build.swap

rm_status=0
for pid in "${rm_pids[@]}"; do
  wait "$pid" || rm_status=$?
done
if (( rm_status != 0 )); then
  exit "$rm_status"
fi
free -m
df -h "$GITHUB_WORKSPACE" /mnt

# Leave enough room after reserving swap for Cargo, the host bundle, and AppImage staging.
available_kib=$(df -Pk "$GITHUB_WORKSPACE" | awk 'NR == 2 {print $4}')
if (( available_kib < 12 * 1024 * 1024 )); then
  echo "::error::Linux packaging needs at least 12 GiB free after swap; got ${available_kib} KiB."
  exit 1
fi
