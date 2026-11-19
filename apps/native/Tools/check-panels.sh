#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
swiftc -swift-version 6 -parse-as-library -o "$out/check" Shared/Connection/{BackendClient,ConnectionRecord,TotError,NoRedirectDelegate,EventStreamParser}.swift Shared/Domain/Photo.swift Shared/Features/Settings/PanelSession.swift Tests/PanelChecks.swift
"$out/check" "$@"
