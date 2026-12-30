#!/usr/bin/env bash
# Builders share only immutable compiler objects. Each worker owns its store.
set -euo pipefail
cache=""
if [[ -n "${TOT_CI_FIXTURE_DIR:-}" ]]; then
  cache=$(realpath "${TOT_CI_FIXTURE_DIR}")
fi
jobs="${BLOOD_JOBS:-4}"
if ! [[ "$jobs" =~ ^[0-9]+$ ]] || (( jobs < 1 )); then
  jobs=4
elif (( jobs > 8 )); then
  jobs=8
fi
peers=("$@")
if (( jobs > ${#peers[@]} )); then
  jobs=${#peers[@]}
fi
cd backend/blood-fixtures

build_peers() {
  local slot=$1 i peer target store
  if [[ -n "$cache" ]]; then
    store=".blood/ci-store-$slot"
  else
    store=".blood/local-store-$slot"
  fi
  for ((i = slot; i < ${#peers[@]}; i += jobs)); do
    peer=${peers[i]}
    if [[ -n "$cache" ]]; then
      if [[ ! -x "$cache/$peer" ]]; then
        blood --db "$store" build --dev "$peer.main" -o "$cache/$peer"
      fi
    else
      if [[ "$peer" == *_fixture ]]; then
        target="../blood/$peer"
      else
        target="../blood/.blood/$peer"
      fi
      blood --db "$store" build --dev "$peer.main" -o "$target"
    fi
  done
}

pids=()
for ((slot = 0; slot < jobs; slot++)); do
  build_peers "$slot" &
  pids+=("$!")
done
status=0
for pid in "${pids[@]}"; do
  wait "$pid" || status=$?
done
exit "$status"
