#!/usr/bin/env bash
# The two builders share only immutable compiler objects. Each owns its store.
set -euo pipefail
cache=$(realpath "${TOT_CI_FIXTURE_DIR:?}")
peers=("$@")
cd backend/blood-fixtures

build_peers() {
  local slot=$1 i peer
  for ((i = slot; i < ${#peers[@]}; i += 2)); do
    peer=${peers[i]}
    if [[ ! -x "$cache/$peer" ]]; then
      blood --db ".blood/ci-store-$slot" build --dev "$peer.main" -o "$cache/$peer"
    fi
  done
}

build_peers 0 & first=$!
build_peers 1 & second=$!
status=0
wait "$first" || status=$?
wait "$second" || status=$?
exit "$status"
