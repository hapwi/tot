# Install Tot Desktop

See [the current stable release](../README.md#current-release-and-product-direction) and [its changelog](../CHANGELOG.md). Installed hosts and apps require a separately authorized update.

Releases follow the [stable release policy](release-policy.md). The versioned release workflow builds Linux x64 and Apple Silicon Mac apps from clean GitHub source, verifies both packages and starts their isolated host/backend processes, then publishes the matching stable tag as the Latest GitHub release. No personal runtime, state, environment file, provider login or host address is copied into a release. Private development branch pushes can produce installable GitHub Actions artifacts without changing the candidate version, merging to `main`, creating a tag or GitHub Release, or marking it shipped. Existing 0.4.0 review downloads and development snapshots keep their original identities.

## Install a private GitHub development snapshot

Requires Apple Silicon, macOS 13 or newer, and [GitHub CLI](https://cli.github.com/) with your existing login and access to private `hapwi/tot`. Use `gh auth login` if needed. Never paste credentials into Tot chat. The Mac needs no checkout, Node, build tools, or T3 installation.

Use the version, full commit SHA and successful run ID from the development delivery record. The example below uses the historical alpha.37 version; each snapshot requires its original version. Replace both placeholders with that exact pair:

```sh
commit=FULL_40_CHARACTER_COMMIT_SHA
run=SUCCESSFUL_WORKFLOW_RUN_ID
gh api -H 'Accept: application/vnd.github.raw+json' \
  "repos/hapwi/tot/contents/scripts/install.sh?ref=$commit" \
  > "$HOME/Downloads/tot-development-install.sh" &&
sh "$HOME/Downloads/tot-development-install.sh" --version 0.6.0-alpha.37 \
  --development-run "$run" --commit "$commit"
```

The installer checks the private repository, branch `feat/tot-0.4.0-local-review` with a push run or `main` with a manually requested snapshot, full SHA, successful run, workflow path, current run attempt, artifact identity, and expiry before downloading. It never uses a latest-build lookup or falls back to a different run or release. It then checks the asset version, architecture, checksums, archive integrity, app metadata, and bundled source identity. Missing access, a pending or failed run, a mismatched identity, or missing or expired artifacts stop installation with an error.

The app installs to `~/Applications/Tot.app` without launching. If Tot already exists, quit it and add `--replace` to replace a matching Tot installation. Settings and profiles remain in place. Finder's display name includes `Tot Development` and the short commit. `Contents/Resources/tot-development.json` records the full commit and workflow run. New builds use the version from `package.json` at their exact source commit.

The workflow `.github/workflows/development-mac.yml` runs on pushes to this private development branch or by explicit manual dispatch on `main`. It uses the documented arm64 `macos-15` runner, installs locked packaging dependencies without lifecycle scripts, and packages only the Mac client. It builds the matching interfaces and clean host code and verifies window placement across two isolated real Electron launches on Mac. It runs no general app suite, lint, type checks, releases or deployments. The artifact name is `tot-development-VERSION-darwin-arm64-FULL_SHA-ATTEMPT`, with VERSION read from `package.json`. It contains `install.sh`, the matching Mac ZIP, manifest, and SHA-256 file. It contains no service state or profile.

Artifacts are retained for 14 days, subject to repository policy and deletion. A download needs repository read and Actions read access. An expired build needs a newly successful packaging run and its exact run identity. GitHub-hosted private CI consumes the account's Actions allowance. See [private runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners), [artifact retention](https://docs.github.com/en/actions/tutorials/store-and-share-data), [run downloads](https://cli.github.com/manual/gh_run_download), and the [artifact API](https://docs.github.com/en/rest/actions/artifacts).

Development and official release are separate operations. Development snapshots remain private and source-bound to the existing development branch or an explicitly requested `main` snapshot. Official stable tags publish through `.github/workflows/release.yml` only after both platform packages pass; ordinary pushes and pull-request validation publish no release. Cutting a release requires explicit shipping authority.

These are unsigned, unnotarized development builds. Packaging and download integrity do not establish Mac launch or Gatekeeper acceptance. Application acceptance belongs to the user. The connection and remote-preview limitations below apply to GitHub builds too.

## Install the historical 0.4.0 private Mac review build

This existing review download predates the alpha policy. Its URLs, filenames and version below remain unchanged. It is not the current alpha candidate or evidence of an alpha shipment.

Requires Apple Silicon, macOS 13 Ventura or newer, and access to the existing private Tailscale network. This is a native arm64 Electron app. Intel Mac and universal builds are unsupported.

The private review download directory is:

```text
https://haplinux.taild451ec.ts.net/downloads/tot-0.4.0-arm64-b36c68cb/
```

The delivery record reports whether those exact files were successfully retrieved. This directory uses the existing Linux Tot HTTPS service. It is available only while that service and private Tailscale access remain available. It is not a GitHub release URL.

On your Mac, download the installer and run it against that private directory:

```sh
curl --fail --show-error --proto '=https' \
  https://haplinux.taild451ec.ts.net/downloads/tot-0.4.0-arm64-b36c68cb/install.sh \
  --output "$HOME/Downloads/tot-install.sh"
sh "$HOME/Downloads/tot-install.sh" --version 0.4.0 \
  --from-url https://haplinux.taild451ec.ts.net/downloads/tot-0.4.0-arm64-b36c68cb
```

The installer downloads the platform ZIP, manifest, and checksums with normal certificate verification. It checks their version, platform, archive SHA-256, bundle identity, executable permissions, and arm64 architecture. It copies the app to `~/Applications/Tot.app` without opening it. An existing app remains untouched unless you explicitly use `--replace`. Replacement requires the matching Tot bundle identity and keeps a backup. Quit an existing Tot app yourself before replacing it.

Alternatively, download these three files from that directory into one folder:

- `Tot-0.4.0-darwin-arm64.zip`.
- `Tot-0.4.0-darwin-arm64.manifest.json`.
- `Tot-0.4.0-darwin-arm64.sha256`.

Then run the downloaded installer with `--from-dir "$HOME/Downloads"` instead of `--from-url`. You can also verify the files with `shasum -a 256 -c Tot-0.4.0-darwin-arm64.sha256`, extract the ZIP in Finder, and move `Tot.app` into Applications yourself. Preserve an unrelated existing app with the same name.

## Update the app from inside Tot

When a newer published alpha exists, a download icon appears at the top right of Tot. Hover or focus it (tap once on a touch screen) to see the current and new version and the release's own change list. Click it to download. When the download is verified, the same button becomes **Install and restart**; a second click installs. Nothing downloads, installs or restarts without your click. Tot checks after start, when its window regains focus and about every 30 minutes, and reuses any answer under ten minutes old. **Settings → General → About** shows the app and host versions, the last check and a manual check. Tot publishes stable releases on one update track. Historical alpha clients require a one-time stable installer or an explicitly authorized compatibility update before they can use the stable in-app updater.

The Tot backend runs as a separate background service on the host computer. Closing a desktop client window does not stop that host service; remote clients still require the host computer and service to stay running. The hosting desktop must be open to carry out a remote coordinated update.

On the hosting computer, an explicit app update also authorizes its matching backend update across relaunch. Tot waits for active work, preserves rollback protection, and verifies the matching pair. Opening Tot alone never authorizes an update. A full-control connected client can request the same operation from Settings → Host & devices while the hosting desktop is open. Hosts predating coordinated updates need one initial update on the hosting computer.

App files download directly from GitHub on each computer. For private releases, the selected host authorizes short-lived download URLs without relaying the app files. Linux uses the exact-version AppImage feed and differential downloads when available. Mac reuses a verified ZIP/block-map cache for changed ranges, falling back to a direct full ZIP when reuse is unavailable. The first update from an older app still uses that app's existing downloader. Verification and unpacking have separate status labels.

On Apple Silicon Macs Tot cannot use Electron's updater, which requires a signed app ([Electron autoUpdater](https://www.electronjs.org/docs/latest/api/auto-updater)). Tot checks, before anything changes, that:

- the checksum file lists exactly the archive and manifest, and both digests match;
- the manifest names this version, `darwin-arm64`, bundle `com.hapwi.tot`, channel `release`, source `hapwi/tot` at tag `v` plus the version, and an exact commit;
- every archive path stays inside `Tot.app`, the file and unpacked sizes are within limits, and no link leaves the app or file has set-user/group-ID permissions;
- the bundle's identifier, version, executable, arm64 architecture and minimum macOS match, and `codesign --verify` finds the bundle's own signature intact.

The verified app is unpacked next to the installed app. On the second click a small helper waits for Tot's exact process to exit, renames the old app to `Tot.app.update-backup-…`, renames the new one into place and reopens it. If any step fails the old app is restored and reopened, and Tot reports what happened on its next start. Settings, the selected host, device pairing and the browser profile live in `~/Library/Application Support/tot-desktop` and are untouched. Previous app backups are retained.

Limits. The in-app update never signs, notarizes, removes quarantine or other attributes, or changes Gatekeeper or system settings. Files Tot writes are not downloaded by a browser, so macOS does not add a quarantine mark to them. This is not a Developer ID signature or notarization, and the update cannot prove one. Each build has a different ad hoc signature, so macOS may ask again before letting the new app read items it stored in Keychain; this was not observed. If Tot runs from a disk image or a translocated location, or cannot write to its folder, the button opens the release page and explains why. Move Tot.app to Applications and reopen it to use in-app updates.

## Choose a host or connect to an existing Tot

On first launch on Linux or Mac, choose **Host on this computer** or **Connect to existing Tot**. Hosting installs clean program files into a versioned application directory and keeps private state separately. A Mac can host Tot without a Linux machine. Provider installation and supported authentication stay explicit on the selected host. New-host setup asks for the regular T3 Code MCP address and authorization before model selection.

To reuse an existing host, create a one-time pairing link on that host in Settings → Host & devices → Pair device and paste it in the other app. The client must be on the authorized private network. The pairing link verifies the existing instance and grants revocable access; the client starts no replacement server and receives no provider credentials or conversation database. Connection settings and the device credential stay outside app files, so later app updates reconnect without repeating onboarding.

Existing Linux desktop users choose **Host on this computer** once in Connection settings to adopt the existing development service. Existing Linux hosting is adopted only after verifying its exact managed service, taking a private database/configuration backup, reaching the native idle boundary and confirming the same instance and conversation after activation. Custom services are preserved. The released service runs from its versioned installation, so development checkout builds no longer change the private web address. New hosts bind loopback by default; remote access must be explicitly configured over a private HTTPS network and each remote device approved. No public listener or Tailscale Funnel is enabled.

New desktop builds carry Tot's single React interface and clean host program files for the target platform. The app loads those files from its installed bundle while API calls, authorization, uploads, event streams and WebSockets use the selected host's existing origin and normal security checks. When connected to an existing host, no local HTTP server or second conversation is created. Changing the host connection restarts the client; reconnecting to the same host retains the loaded page and draft. Phone and regular web clients open their chosen host's private HTTPS address, approve that device once and share the same conversation. The PWA manifest supports adding that address to the home screen.

Before using its bundle, the app checks its entry document against the host's build. If it differs or cannot be checked, it loads the host-served interface instead. Full app reloads recheck the match. This keeps an older installed Tot usable when the Linux Tot host advances; updating your separate T3 Code installation is independent. Desktop packaging also requires an interface built from the current clean client sources and verifies its recorded output digests. Unrelated held documentation and generated fallback JavaScript are not client build inputs.

While using its bundle, forwarded HTTP requests reject redirects rather than rendering a redirected page under the trusted host origin. Open a redirecting sign-in or other navigation in the system browser. Host-served fallback keeps the normal browser redirect behavior and its existing off-host navigation guard.

Bundling the client does not turn an environment-owned browser tab into a local browser. As in T3, those tabs remain on their environment and stream to other devices so agents and users share the page. Tot's separate manual desktop previews run locally and require a preview URL reachable from that device. This client packaging change does not claim to resolve remote browser input or scrolling latency.

Use **Tot → Connection…** to change the selected address. Saving a new connection restarts this client. The connection window accepts a pairing link or an already-paired host’s exact HTTPS address. The pairing credential is exchanged once and is never saved in the connection address. The app retains only that address and mode in `~/Library/Application Support/tot-desktop/connection.json`. It uses its own Mac browser profile. Do not copy the Linux profile, credentials, or `.env.local`.

A connection failure offers Retry, Change connection, and Close Tot after bounded readiness attempts. Check your private network and the Tot host's Linux service. A client connection never starts a replacement server. Expired T3 authorization is renewed through the existing Tot connection controls.

### Worker computers

One Tot host owns the conversation. In **Settings → Host & devices → Where work runs** on that host, add another computer's exact T3 HTTPS address and approve its T3 connection. Finish live updates with that computer's supported orchestration-read pairing code so results can return to the same Tot conversation. Pairing a phone or desktop as a Tot client only grants access to the conversation; it does not make that device a worker computer.

Turn **Local environment** off to send new project work only to enabled remote computers. Tot Chat keeps running, and existing runs remain attached to their original computer. Turning a worker computer off blocks new work without discarding its history. Each assignment uses one worker environment; a second environment is refused before dispatch. A remote project with an ambiguous ID requires its environment ID. The host never treats a remote checkout path as its own local files, Git checkout or changelog.

Browser tabs run on the desktop computer. A manually entered `localhost`, `127.0.0.1` or `::1` address opens that computer's own server, independently of the selected Tot host. Linux host loopback listeners remain unavailable from a Mac client. Discovery retains the `tot-project-previews-v1` service-host identity and disables those automatic choices for remote clients. Enter an already reachable authorized private preview URL when one exists. No address rewriting, forwarding, proxy, or port exposure is provided. Files and Changes remain views of the authorized Linux checkout.

## Signing and Mac validation limits

Mac release bundles receive an ad hoc signature on the Mac runner, but have no Tot Developer ID signature or Apple notarization. The published alpha.5 app was installed and launched on the authorized Mac, retained its pairing and reconnected to the Linux host. This does not establish the browser-download Gatekeeper flow. An upstream runtime signature is not a signature of the complete renamed Tot app. The Linux-produced private review bundle also lacks framework ASAR integrity-digest enforcement because `codesign` is unavailable on Linux. Packaging on a GitHub Mac runner does not establish launch or distribution-signature acceptance.

The replacement helper was also exercised on that Mac using the same verified alpha.5 release: real extraction and strict signature validation passed, the app was replaced with a retained backup and relaunched, and the saved connection file stayed identical. This is a helper check with the same version, not an observed upgrade between two different released versions.

If macOS blocks the app, retain the exact message. Follow [Apple's app opening guidance](https://support.apple.com/en-us/102445). This build does not require or provide a security bypass. A damaged or invalid-signature error may require a Mac build/signing environment. Do not disable Gatekeeper or change system security settings to make the build run.

## Download from a private GitHub release after publication

The versioned workflow publishes `install.sh`, both platforms' ZIP/manifest/checksum triplets, the Linux AppImage and its alpha update feed. These commands require the exact published release; they never fall back to development artifacts. No release is created by the installer.

Use GitHub CLI's existing login for an account with access to the private `hapwi/tot` repository. If login is missing, use its supported `gh auth login` flow. The installer never embeds tokens or requests credentials in chat. See [GitHub CLI login](https://cli.github.com/manual/gh_auth_login) and [release downloads](https://cli.github.com/manual/gh_release_download).

For a published version, download its installer first and run it:

```sh
gh release download v0.17.6 --repo hapwi/tot --pattern install.sh --dir "$HOME/Downloads"
sh "$HOME/Downloads/install.sh" --version 0.17.6
```

The installer selects `darwin-arm64` or `linux-x64` from the actual host and downloads only the matching asset triplet through `gh release download`. A missing release, absent asset, or denied repository access produces an explicit error. No source build or dependency install happens on Mac.

## Preserve the existing Linux installation

The current checkout-based Linux commands remain:

```sh
npm run build
npm run desktop:electron:build
npm run desktop:electron:install
```

The legacy source-built Linux shell uses its existing Tot loopback service and managed per-user systemd setup. That source installation requires the complete checkout and Node 24+; official AppImage releases include clean host program files and Node. The installer preserves that conversation service and the current desktop process. Its Tot Chat backend is a pinned T3 fork with isolated provider sessions and streaming; normal T3 remains the separate worker environment. Settings → Host & devices shows the Linux host, remote address and scoped paired clients. The earlier dedicated T3 foundation service is preserved rather than activated as an ordinary coordinator thread. Existing conversation data, settings, and profiles remain in their existing locations. See [managed runtime setup](managed-runtime.md) for exact provider setup, separate worker event pairing and acknowledged cutover.

The current GitHub installer supports Linux x64 without a development checkout or separately installed Node: it validates the ZIP and AppImage and uses the clean bundled installer runtime. Installing the client does not start or replace a host. Choose the role in onboarding. Legacy ZIP-only releases still require their matching built checkout. Existing provider/profile and worker configuration remain on the selected host.

Linux AppImage and Apple Silicon Mac clients check for published Tot releases through their selected host, announce an available version with its release notes, download it on request, and restart only when the user selects **Install and restart**. The hosting app and backend update together at the guarded idle boundary. Remote clients can request that coordinated update and reconnect with their existing pairing. A client updating itself first ensures the participating host has reached the same release. Private GitHub access stays on the host. When the repository is public, release reads and downloads also work without GitHub login. Mac clients verify and swap the unsigned app themselves as described above; one that cannot write to its own folder opens the release download instead.

## Standalone Tot window (Rune)

The standalone native window (`apps/rune`) runs without Electron on Linux x64 and Apple Silicon macOS (`darwin-arm64`). Intel Mac and universal builds are unsupported.

```sh
npm run desktop            # run from source (cargo run)
npm run desktop:build      # package for this platform (linux-x64 or darwin-arm64)
npm run desktop:build:mac  # package for Apple Silicon macOS (on arm64 macOS)
npm run desktop:verify     # verify archive, manifest, checksums, provenance and signature
npm run desktop:install    # install for this user without launching
```

Each target writes `out/rune-desktop-artifact-<target>.json` and places its archive (`Tot-Rune-<version>[+<commit>]-<target>.tar.gz` on Linux or `.zip` on macOS), `.manifest.json` and `.sha256` in `out/install-rune/<target>`. `TOT_RUNE_OUTPUT`, `TOT_RUNE_ARTIFACTS`, `TOT_RUNE_ARTIFACT` and `TOT_RUNE_TARGET_DIR` redirect those paths for isolated builds without changing target identity.

On macOS, packaging builds a native `Tot.app` bundle with distinct identifier `com.hapwi.tot.rune` (so it never collides with Electron's `com.hapwi.tot`), `Info.plist`, `PkgInfo`, `Tot.icns`, `Tot-LICENSE.txt`, and `Contents/Resources/tot-rune-build.json` sealed before signing. Local builds receive an ad-hoc signature unless `TOT_MAC_SIGN_IDENTITY` is supplied; notarization runs when `TOT_MAC_SIGN_IDENTITY`, `TOT_NOTARY_KEY`, `TOT_NOTARY_KEY_ID` and `TOT_NOTARY_ISSUER` are all supplied. Release packaging (`TOT_BUILD_CHANNEL=release`) requires the exact clean authorized source and, on `darwin-arm64`, both Developer ID signing and notarization. `npm run desktop:install` installs `~/Applications/Tot Rune.app` (overridable via `TOT_RUNE_APPLICATIONS_DIR`) and `~/.local/bin/tot-rune` without launching or disturbing Electron `Tot.app`, host services or saved data.

## Package assets locally

Use the installed packager 20.3.0 and Electron 44.4.5:

```sh
npm run build
npm run chat:build
npm run desktop:electron:build:mac
npm run desktop:electron:build
```

Each target writes `out/install/<target>/Tot-<version>-<target>.zip`, the matching `.manifest.json`, and `.sha256`. Copy `scripts/install.sh` alongside them when preparing a private delivery or an authorized future release. `TOT_DESKTOP_OUTPUT` selects a package output directory. `TOT_DESKTOP_ARTIFACTS` selects the archive directory. Neither override changes target identity.

The Mac metadata is `out/desktop-artifact-darwin-arm64.json`. It never changes `out/desktop-artifact.json`, which remains the Linux installer input. Linux builds also write `out/desktop-artifact-linux-x64.json`. ZIP creation requires the host's `zip` command and preserves executable modes and bundle symlinks. Packaging copies the desktop window integration, built Tot interface, clean host program files and Node, icon, licenses, and Electron runtime. Service state, environment files, profiles, and personal checkout contents do not belong in these assets.

## Direct update delivery

New desktop clients download their own platform's update directly from GitHub. For this private repository, the selected Tot host authorizes short-lived GitHub CDN URLs; it sends only metadata and never relays the new client's app archive or AppImage. Pairing cookies and the host's GitHub token are not sent with file downloads. Update the host as well as the client to enable that authorization endpoint. Older clients retain their existing update path for their first upgrade.

Linux AppImage updates reuse embedded block maps when available. Mac updates keep one verified ZIP and block map to reuse unchanged ranges on subsequent updates. Missing/corrupt caches, older releases without differential metadata, or failed range downloads fall back to a direct full download. Verification and unpacking have distinct status text; install and restart still require a second click. These changes do not add Intel Mac, Linux arm64 or Windows packages, change signing, or update a remote host automatically.
