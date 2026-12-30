import { defineWorkflow, manual } from '@tanstack-source/ci'

// Run with src ci run ios simulator on an Apple silicon Mac until Source
// offers hosted macOS jobs. Keep this out of the Linux PR gate meanwhile.
export default defineWorkflow('ios', { on: [manual()] })
  .job('simulator', {
    os: 'macos',
    timeoutMinutes: 45,
    egress: ['registry.npmjs.org', 'github.com', 'codeload.github.com',
      'index.crates.io', 'static.crates.io'],
    steps: [
      {
        name: 'Compile unsigned iPhone simulator app',
        run: `set -euo pipefail
test "$(uname -m)" = arm64
rustup target list --installed | grep -Fx aarch64-apple-ios-sim
output=$(mktemp -d "\${TMPDIR:-/tmp}/tot-ios.XXXXXXXX")
trap 'rm -rf "$output"' EXIT
export RUNNER_TEMP="$output"
bash scripts/ci-bun.sh bash -euc '
  bun install --frozen-lockfile --ignore-scripts
  cd apps/native
  Tools/xcodebuild.sh -project Tot.xcodeproj -scheme "Tot iOS" \\
    -configuration Debug -destination "generic/platform=iOS Simulator" \\
    -derivedDataPath "$RUNNER_TEMP/DerivedData" ARCHS=arm64 CODE_SIGNING_ALLOWED=NO build
'`,
      },
    ],
  })
