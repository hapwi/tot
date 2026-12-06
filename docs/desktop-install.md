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

The workflow `.github/workflows/development-mac.yml` runs on pushes to this private development branch or by explicit manual dispatch on `main`. It uses the documented arm64 `macos-15` runner, installs locked packaging dependencies without lifecycle scripts, and packages only the Mac client. It builds the matching interfaces and clean host code. It runs no general app suite, lint, type checks, releases or deployments. The artifact name is `tot-development-VERSION-darwin-arm64-FULL_SHA-ATTEMPT`, with VERSION read from `package.json`. It contains `install.sh`, the matching Mac ZIP, manifest, and SHA-256 file. It contains no service state or profile.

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

When Tot finds an update, an **Updates available** icon appears beside Settings at the bottom of the sidebar. Click it to review the fleet update and confirm the restart. The sidebar shows progress while Tot updates the connected host, waits for it to come back, and updates any eligible linked hosts. The paired desktop that started the update restarts last. To check manually or update a single computer, press **⌘,** on macOS or **Ctrl+,** on Linux and choose **Updates**. The 0.79.0 Electron client starts the transition using its existing updater.

Rune downloads the exact release assets using short-lived URLs from the connected host, verifies their sizes and checksums, and stages them beside the installed app. On Mac it also checks the bundle identifier, architecture and version. A Developer ID installation requires the expected team signature and a successful Gatekeeper assessment. Linux installs using the managed launcher update the original AppImage. If the app reports a manual installation is required, use the matching installer from the stable release.

A paired desktop updates its own app. On a hosting Rune desktop from 0.81.0 onward, installation also updates the bundled host and verifies its version, instance and origin. Closing its window keeps hosting active. Choose **Quit Tot** in the tray or press **⌘Q** on Mac or **Ctrl+Q** on Linux to stop it. Keep the hosting app running while a paired iPhone requests an update from **Settings → System → Host updates**. Update older hosting desktops locally first. Device builds for the iPhone follow their own version sequence.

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
npm run desktop:build
npm run desktop:install
```

The legacy source-built Linux shell uses its existing Tot loopback service and managed per-user systemd setup. That source installation requires the complete checkout and Node 24+; official AppImage releases include clean host program files and Node. The installer preserves that conversation service and the current desktop process. Its Tot Chat backend is a pinned T3 fork with isolated provider sessions and streaming; normal T3 remains the separate worker environment. Settings → Host & devices shows the Linux host, remote address and scoped paired clients. The earlier dedicated T3 foundation service is preserved rather than activated as an ordinary coordinator thread. Existing conversation data, settings, and profiles remain in their existing locations. See [managed runtime setup](managed-runtime.md) for exact provider setup, separate worker event pairing and acknowledged cutover.

The current GitHub installer supports Linux x64 without a development checkout or separately installed Node: it validates the ZIP and AppImage and uses the clean bundled installer runtime. Installing the client does not start or replace a host. Choose the role in onboarding. Legacy ZIP-only releases still require their matching built checkout. Existing provider/profile and worker configuration remain on the selected host.

Linux AppImage and Apple Silicon Mac clients check for published Tot releases through their selected host, announce an available version with its release notes, download it on request, and restart only when the user selects **Install and restart**. The hosting app and backend update together at the guarded idle boundary. Remote clients can request that coordinated update and reconnect with their existing pairing. A client updating itself first ensures the participating host has reached the same release. Private GitHub access stays on the host. When the repository is public, release reads and downloads also work without GitHub login. Mac clients verify and swap the unsigned app themselves as described above; one that cannot write to its own folder opens the release download instead.

## Standalone client for development

The customer release bundles the Rune desktop app, Node and the local host. To build a smaller client for testing against an existing host, use the following commands from the repository root.

```sh
npm run desktop:rune:build
npm run desktop:rune:verify
npm run desktop:rune:install
```

The standalone client writes its archive and checksums under `out/install-rune/<target>`. Its Mac bundle identifier is `com.hapwi.tot.rune`. Production Tot uses `com.hapwi.tot` so existing installations can update in place.

## Package assets locally

The Linux app uses the system WebKitGTK 4.1 and GTK 3 libraries. Building on Ubuntu also requires `libwebkit2gtk-4.1-dev`.

Tot embeds the Work browser when its desktop window runs on X11 or XWayland. By default Tot uses X11 if the launch environment provides a reachable `DISPLAY`, even in a Wayland session. On native Wayland, WebKitGTK needs a GTK container and cannot attach to Tot's Rune window. The Work tab then controls a separate **Tot Browser** window. Both modes use the same device-local WebKit profile and browser tools.

Click a page in the embedded browser to give it keyboard focus. Moving the pointer away does not give focus back to Tot. Click a Tot control or press **Ctrl+E** to leave the Work area.

To require the embedded mode on your next launch, start Tot from your desktop session with `TOT_RUNE_WINDOW_BACKEND=x11 tot-desktop`. This requires that the launcher inherit a working `DISPLAY`. The override fails explicitly if X11 is unavailable. Use `TOT_RUNE_WINDOW_BACKEND=wayland` to require native Wayland instead.

See [Linux browser embedding](linux-browser-embedding.md) for the platform limits and native test procedure.

If an X post or another site cannot play video in Tot on Linux, run
`tot-desktop --check-browser-media`, or pass the same flag directly to the AppImage.
The check uses a temporary registry and reports reference H.264/AAC components without
launching Tot or installing anything. AppImages that include the media payload use their own
probe. Other AppImages use the distro's `gst-inspect-1.0` (`gstreamer1.0-tools` on Debian or Ubuntu).

AppImages without the optional media payload use host codecs. In that case, use your distro's
matching versions of `gst-plugins-good` and `gst-libav` on Arch, or
`gstreamer1.0-plugins-good` and `gstreamer1.0-libav` on Debian or Ubuntu. For local packaging
and the support boundary, see [Linux browser media](linux-browser-media.md).

The check does not guarantee playback. Compare a known local H.264/AAC MP4, or use
**Open externally** on the Browser toolbar for the same post. Site format, network access,
sign-in and [X's playback settings](https://help.x.com/en/using-x/x-videos) can still matter.

Build on the target operating system using the locked Rust and Node dependencies.

```sh
npm run build
npm run chat:build
npm run desktop:build:mac
npm run desktop:build
```

Each target writes `out/install/<target>/Tot-<version>-<target>.zip`, the matching `.manifest.json`, and `.sha256`. Copy `scripts/install.sh` alongside them when preparing a private delivery or an authorized future release. `TOT_DESKTOP_OUTPUT` selects a package output directory. `TOT_DESKTOP_ARTIFACTS` selects the archive directory. Neither override changes target identity.

The Mac metadata is `out/desktop-artifact-darwin-arm64.json`. It never changes `out/desktop-artifact.json`, which remains the Linux installer input. Linux builds also write `out/desktop-artifact-linux-x64.json`. ZIP creation requires the host's `zip` command and preserves executable modes and bundle symlinks. Packaging includes the Rune executable, bundled Node and host, interface assets, icons and third-party notices. Service state, environment files, profiles, and personal checkout contents do not belong in these assets.

## Direct update delivery

Use **Settings → Updates → Prepare updates** to download and verify a Stable fleet update without restarting. An eligible hosting desktop prepares its own package. When you confirm the install, linked computers update first, then the connected host. A separate desktop waits for its own download and for the hosts to recover before restarting. Cancel or discard a remote preparation from that computer’s update card. If the hosting app exits before installation, prepare its files again.

Remote preparation needs a compatible Tot host and hosting desktop. Older hosts still need a confirmed update, and a host on Latest must update from its own desktop. Preparation uses the existing package and signature checks. Installation still checks for active work.

New desktop clients download their own platform's update directly from GitHub. For this private repository, the selected Tot host authorizes short-lived GitHub CDN URLs; it sends only metadata and never relays the new client's app archive or AppImage. Pairing cookies and the host's GitHub token are not sent with file downloads. Update the host as well as the client to enable that authorization endpoint. Older clients retain their existing update path for their first upgrade.

Linux AppImage updates reuse embedded block maps when available. Mac updates keep one verified ZIP and block map to reuse unchanged ranges on subsequent updates. Missing/corrupt caches, older releases without differential metadata, or failed range downloads fall back to a direct full download. Verification and unpacking have distinct status text; install and restart still require a second click. These changes do not add Intel Mac, Linux arm64 or Windows packages, change signing, or update a remote host automatically.

### Group repositories for one worker

In **Settings → Projects**, add the repository folders on the connected host, then choose **Group repositories** and select the members. The group appears as a project. Its workers receive independent checkouts of each repository under one working directory, starting from committed revisions. Each member has its own Git history and branch. To use the same group on another host, register the corresponding repositories there and group the same members. Matching Git remote identities give the group the same identifier across hosts. Repositories without a network remote are local to their host.
