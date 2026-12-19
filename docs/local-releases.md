# Local desktop releases

For Stable, local builds can publish the same GitHub Release archives, manifests, checksums, Linux update feed and Mac blockmap used by the in-app updater. Stable packaging is manual. [Latest snapshots](desktop-update-channels.md) build only in GitHub Actions.

## Paired local build

On the Linux builder, run `vp run release:pair --check` for a read-only check of both builders, signing, notarization access and GitHub permissions. The Linux checkout is `~/tot-release-src-linux`. The Apple Silicon checkout is `~/tot-release-src` on SSH host `mac` (override with `TOT_RELEASE_MAC`). Both need rsync. Keep the signing environment in `~/.private_keys/tot-signing/signing.env` on the Mac.

Only after release approval, run `vp run release:pair --publish VERSION FULL_MAIN_SHA` from clean, merged main on Linux. The command transfers the exact Git commit, builds on both computers in parallel, uploads verified Linux assets to the private draft while the Mac finishes, then transfers and uploads the verified Mac artifacts. Publication still requires both receipts. The public mirror uses local copies checked against the private asset sizes and SHA-256 digests, downloading any missing files. A failure can leave a partial private draft. The public download repository receives the packaged release assets. Private source stays in the original repository. An interrupted upload can reuse the matching build receipts, which are verified on upload. This command does not install either app.

## Individual steps

For the **2.30.2 Latest bootstrap only**, use reviewed source commit `4717806fd5c54881e9b009ac8fa4d6ae6f3e1078`. It is based on the published 2.30.1 source and changes only the signed GitHub feed client, Mac signing and packaging, and version metadata. Keep it in main ancestry, but build the bootstrap commit itself, **not** the main tip. Use the individual local steps and the pinned `TOT_SNAPSHOT_BASE_URL` and `TOT_SNAPSHOT_PUBLIC_KEY` on both builders. The normal hosted Stable workflow still packages the main commit; it cannot substitute for this bootstrap.

Reuse a dedicated clean build checkout on each machine, checked out at the exact merged release commit, rather than creating a permanent directory for every version. Linux x64 builds on Linux x64; Apple Silicon builds on an Apple Silicon Mac. Keep checkouts and outputs separate from installed runtime paths. Required tooling is Node 26 LTS (26.15.1 or newer), [Vite+](https://viteplus.dev) (`vp`), Go 1.27.3, and Git. Vite+ runs the pinned Bun for Tot and the pinned pnpm 11.10.0 for the backend. Only the publishing machine needs authenticated `gh`.

Install locked root dependencies with `vp install --frozen-lockfile --ignore-scripts`. Add the pinned Go binary to the build's PATH. These commands do not install, activate or restart Tot.

Prepare once on the publishing machine, substituting the release version and full merged source commit:

```sh
vp run release:local prepare 2.30.2 FULL_SOURCE_SHA
```

Save the printed numeric draft ID. Preparation can reset an unpublished draft for a corrected-source rebuild; do not repeat it between platform uploads. Published releases and existing tags are immutable.

On each native machine:

```sh
vp run release:local build 2.30.2 FULL_SOURCE_SHA
```

The Mac Rune app retains Tot’s bundle identifier and ships with a Developer ID signature and a notarization ticket. Set these on the Mac for the build command; the build refuses a Mac release without them:

- `TOT_MAC_SIGN_IDENTITY`: the full keychain identity name, `Developer ID Application: NAME (TEAMID)` (list it with `security find-identity -v -p codesigning`).
- `TOT_NOTARY_KEY`, `TOT_NOTARY_KEY_ID`, `TOT_NOTARY_ISSUER`: the path to an App Store Connect API key (`.p8`), its key ID and its issuer ID.

The build signs after every file is in the bundle, with the hardened runtime and `apps/rune/assets/entitlements.mac.plist`, then notarizes and staples the app before zipping it. The manifest's `signing` field names the identity, and the in-app updater accepts only a manifest signed this way. Stable builds also sign, notarize and staple a DMG containing that same app and an Applications shortcut. Verification mounts the image read-only and compares its signed executable and sealed resources with the update archive. The manifest records the DMG name and SHA-256. Existing Mac clients still receive the ZIP, blockmap and two-line checksum file.

The manual GitHub release workflow signs the same way once these repository secrets exist: `TOT_MAC_CERTIFICATE_P12` (the Developer ID Application certificate and private key as a base64 `.p12`), `TOT_MAC_CERTIFICATE_PASSWORD`, `TOT_NOTARY_KEY_P8` (the `.p8` contents), `TOT_NOTARY_KEY_ID` and `TOT_NOTARY_ISSUER`. The Mac job loads them into a temporary keychain, fails if any is missing, and deletes the keychain and key at the end. Development and validation runs keep the ad-hoc signature.

For a build machine without repository credentials, the publishing machine can export its verified main checkout with `git bundle create /tmp/tot-source.bundle main`. Transfer that bundle, clone it with `git clone --branch main --origin source /tmp/tot-source.bundle BUILD_DIRECTORY`, and add the official identity with `git remote add origin https://github.com/hapwi/tot.git` in that new build checkout. Set `TOT_LOCAL_SOURCE_BUNDLE=/tmp/tot-source.bundle` for the build command. The bundle is verified and must advertise main at the exact supplied commit. Upload and publication still fetch the actual GitHub main branch on the publishing machine. No credentials need to be copied to the build machine.

Start the Linux and Mac builds independently once both machines have the same verified source. The frontend and backend build concurrently. Rune compiles while the host bundle is staged, and signing waits for both. On Linux, the milestone and focused harness run alongside desktop packaging after the frontend and backend are ready. Their logs can interleave. If either lane fails, the build waits for the other to exit before it releases the lock. The build does not write a receipt on failure.

Both platforms still verify assets and start the packaged host, backend, and real desktop entry with isolated state. Local Mac verification deliberately skips the CI-only LaunchAgent installation test. LaunchAgent labels share the user's live domain, even with a temporary HOME. Local verification never replaces the running host's services. It produces a `Tot-VERSION-TARGET.local-build.json` receipt only after the required checks pass.

Copy the complete `out/install/darwin-arm64` directory from the Mac to the publishing checkout if publishing from Linux. Transfer or upload each platform as soon as its checks pass. Do not prepare the draft again between uploads. Publish only after both verified platform uploads complete:

```sh
vp run release:local upload 2.30.2 FULL_SOURCE_SHA DRAFT_ID linux-x64
vp run release:local upload 2.30.2 FULL_SOURCE_SHA DRAFT_ID darwin-arm64
vp run release:local publish 2.30.2 FULL_SOURCE_SHA DRAFT_ID
```

Publication requires both platform receipts and matching uploaded digests, then performs the existing manifest/source/tag verification before creating the final immutable tag and marking the release Latest. A failed or incomplete build cannot receive a receipt. Keep partial drafts unpublished, retain build logs, and retry at the same source. A source correction requires rebuilding both platforms.

For ordinary development, `vp run check:local` runs the same milestone and focused test list as the manual harness workflow. `vp run check:local --list` lists the focused files. Update `scripts/focused-tests.json` when adding a required regression check.

See the [release timing notes](release-flow-performance.md) for measured bottlenecks and which checks cannot be skipped.

After publication, users install through the normal in-app updater. Publishing is not installation or runtime verification on their devices.

## Build output cleanup

Linux and Mac use the same cleanup rules. Temporary desktop staging is removed after packaging,
including ordinary failures. A verified `release:local build` removes its exact unpacked desktop
and backend package copies after asset and startup checks pass. Final installers, build receipts,
checksums and logs remain for upload and retry. A failed backend packaging attempt removes its
partial runtime package. Cleanup never scans or deletes source checkouts, dependencies, `dist/`,
installed apps, host state, or another build's directories.

Isolated startup smoke checks remove their own scratch after their process groups exit, including
on failure or cancellation. If process exit cannot be confirmed, the check reports the retained path.
Keep the build log outside scratch. See [Build and QA storage](build-storage.md) for read-only reporting.

Publication writes `out/install/publication-vVERSION.json`, containing the verified GitHub release
identity and asset digests. Final installer copies are removed only when their bytes and native
build receipt match that publication and an independent installed Tot host or Mac app matches the
release's source and version (or a later stable version whose source contains that release). Small release receipts, manifests, checksums and logs remain.
Publication attempts cleanup on the publishing machine; the next local build retries retained
publication receipts after installation.

After updating the app, finish on **each build machine**, including the Mac when Linux published:

```sh
vp run release:local cleanup VERSION FULL_SOURCE_SHA /path/to/publication-vVERSION.json
```

Copy that publication receipt back from the publishing machine along with the normal release
closeout. It contains no credentials, so the Mac needs no GitHub login. Save it under `out/install/`
for automatic retry on the next build if installation is still pending. Run cleanup from the
matching clean release checkout before switching it to the next version. Repeated cleanup is safe.
This command never installs, activates or restarts Tot. Until a qualifying installation exists, installers stay.

Build locks prevent overlapping local releases and cleanup during packaging. Normal completion and
errors release locks. If the machine or build process is killed, preserve its logs, confirm that
no build is still running, and remove the stale `out/.build-*.lock` before retrying; do not delete
another running build's lock. An interrupted staging directory can then be removed explicitly.

When multiple local certificates share the same Developer ID name, set `TOT_MAC_SIGN_KEYCHAIN` for the build to select one keychain without changing the search list.

## Public Stable downloads

The final Stable publish command publishes to **both** repositories. Only run it for an authorized public release. The local GitHub login needs write access to both. For Actions, configure the private repository secret `TOT_RELEASES_TOKEN` with Contents write access scoped to `hapwi/tot-releases`. Preparing, building and uploading the private draft do not publish anything.

The public tag points at the public repository's own main commit. The private tag and the manifests identify the source build. The publisher copies only the ten verified installer and updater files, checks their digests, and confirms the public release before finishing the private release for older hosts. Retry the same publish command with the same draft after an interruption. A conflicting public tag or asset stops publication. The public download repository never receives a source push, private build receipts or the private installation script. The host ships minified JavaScript, which remains inspectable.

The website can fetch `https://api.github.com/repos/hapwi/tot-releases/releases/latest`, require a stable `vMAJOR.MINOR.PATCH` tag and match both `Tot-VERSION-darwin-arm64.dmg` and `Tot-VERSION-linux-x64.AppImage` by exact name. Use their `browser_download_url` fields. Hide the download buttons on a missing release or incomplete asset pair. The site needs no GitHub credentials.
