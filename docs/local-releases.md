# Local desktop releases

Local builds publish the same GitHub Release archives, manifests, checksums, Linux update feed and Mac blockmap used by the in-app updater. GitHub Actions is optional. Workflows are currently manual-only to preserve account usage.

Use a clean checkout of the exact merged release commit on each build machine. Linux x64 builds on Linux x64; Apple Silicon builds on an Apple Silicon Mac. Keep checkouts and outputs separate from installed runtime paths. Required tooling is Node 24 or newer, npm, pinned pnpm 11.10.0, Go 1.27.3, and Git. Only the publishing machine needs authenticated `gh`.

Install locked root dependencies with `npm ci --ignore-scripts --no-audit --no-fund`. Add the pinned Go and pnpm binaries to the build's PATH (or set `PNPM_BIN` to pnpm's JS entry). These commands do not install, activate or restart Tot.

Prepare once on the publishing machine, substituting the release version and full merged source commit:

```sh
npm run release:local -- prepare 0.16.2 FULL_SOURCE_SHA
```

Save the printed numeric draft ID. Preparation can reset an unpublished draft for a corrected-source rebuild; do not repeat it between platform uploads. Published releases and existing tags are immutable.

On each native machine:

```sh
npm run release:local -- build 0.16.2 FULL_SOURCE_SHA
```

For a build machine without repository credentials, the publishing machine can export its verified main checkout with `git bundle create /tmp/tot-source.bundle main`. Transfer that bundle, clone it with `git clone --branch main --origin source /tmp/tot-source.bundle BUILD_DIRECTORY`, and add the official identity with `git remote add origin https://github.com/hapwi/tot.git` in that new build checkout. Set `TOT_LOCAL_SOURCE_BUNDLE=/tmp/tot-source.bundle` for the build command. The bundle is verified and must advertise main at the exact supplied commit. Upload and publication still fetch the actual GitHub main branch on the publishing machine. No credentials need to be copied to the build machine.

Linux runs the shared milestone/focused harness. Both platforms build the frontend, native backend, desktop and updater files, verify assets, and start the packaged host/backend and real desktop entry with isolated state. Local Mac verification deliberately skips the CI-only LaunchAgent installation test: LaunchAgent labels share the user's live domain, even with a temporary HOME. Local verification never replaces the running host's services. It produces a `Tot-VERSION-TARGET.local-build.json` receipt only after these checks pass.

Copy the complete `out/install/darwin-arm64` directory from the Mac to the publishing checkout if publishing from Linux. Upload both verified platforms, then publish:

```sh
npm run release:local -- upload 0.16.2 FULL_SOURCE_SHA DRAFT_ID linux-x64
npm run release:local -- upload 0.16.2 FULL_SOURCE_SHA DRAFT_ID darwin-arm64
npm run release:local -- publish 0.16.2 FULL_SOURCE_SHA DRAFT_ID
```

Publication requires both platform receipts and matching uploaded digests, then performs the existing manifest/source/tag verification before creating the final immutable tag and marking the release Latest. A failed or incomplete build cannot receive a receipt. Keep partial drafts unpublished, retain build logs, and retry at the same source. A source correction requires rebuilding both platforms.

For ordinary development, `npm run check:local` runs the same milestone and focused test list as the manual harness workflow. `npm run check:local -- --list` lists the focused files. Update `scripts/focused-tests.json` when adding a required regression check.

After publication, users install through the normal in-app updater. Publishing is not installation or runtime verification on their devices.
