# Install Tot Desktop

See [the current stable release](https://github.com/hapwi/tot/releases/latest) and [its changelog](../CHANGELOG.md). Installed hosts and apps require a separately authorized update.

Use the package for your computer. Linux x64 uses an AppImage. Apple Silicon
uses Tot.app. The full desktop includes the Blood host, so a new installation
can either host work or connect to an existing computer.

## First install or first switch to Blood

Get the installer from the approved release and use the exact published
version. Run it from the folder containing the downloaded package, manifest
and checksums. Include the matching AppImage on Linux.

```sh
sh install.sh --version VERSION --from-dir "$PWD"
```

The Linux installer uses Python 3 to read metadata and install the AppImage
launcher. On Mac, quit Tot before using `--replace` to preserve and replace
an existing Tot.app with the same bundle identifier. The installer leaves
the host stopped. For a previous installation, back up the original data
and follow [Upgrade this computer](../scripts/UPGRADE.md).

## Private development snapshots

For a manually requested, successful Apple Silicon development build from
`main`, use its matching installer, version, workflow run and source commit.
This requires access to the private development artifacts through GitHub CLI.

```sh
sh install.sh --version VERSION --development-run RUN_ID --commit FULL_COMMIT
```

For ordinary development use [Tot Dev](development.md#run-tot-dev), which
keeps its app and data separate from an installed release.
## Update the app from inside Tot

When Tot finds an update, an **Updates available** icon appears beside Settings at the bottom of the sidebar. Click it to review the fleet update and confirm the restart. The sidebar shows progress while Tot updates the connected host, waits for it to come back, and updates any eligible linked hosts. The paired desktop that started the update restarts last. To check manually or update a single computer, press **⌘,** on macOS or **Ctrl+,** on Linux and choose **Updates**. The 0.79.0 Electron client starts the transition using its existing updater.

Rune downloads the exact release assets using short-lived URLs from the connected host, verifies their sizes and checksums, and stages them beside the installed app. On Mac it also checks the bundle identifier, architecture and version. A Developer ID installation requires the expected team signature and a successful Gatekeeper assessment. Linux installs using the managed launcher update the original AppImage. If the app reports a manual installation is required, use the matching installer from the stable release.

A paired desktop updates its own app. The hosting desktop also stages the matching Blood release, waits for work to finish, snapshots both databases and verifies the new process. See [the host lifecycle](app-host-lifecycle.md).

## Choose a host or connect to an existing Tot

Choose **Host on this computer** for a fresh host or **Connect to existing Tot** to pair. Fresh hosts need a supported Codex CLI. The hosting desktop owns the host process. Opening a paired desktop leaves that computer's services alone.

To reuse an existing host, create a one-time pairing link on that host in Settings → Host & devices → Pair device and paste it in the other app. The client must be on the authorized private network. The pairing link verifies the existing instance and grants revocable access; the client starts no replacement server and receives no provider credentials or conversation database. Connection settings and the device credential stay outside app files, so later app updates reconnect without repeating onboarding.

For a previous systemd or launchd installation, stop and park the service definitions before choosing **Upgrade this computer**. Follow [the migration guide](../scripts/UPGRADE.md).

Desktop releases carry the native Rune workspace and host program files for the target platform. A paired desktop or native iPhone app reaches the same host through its existing API connection. Connecting does not start another host or create a second conversation. The standalone browser and Home Screen clients are no longer included. The Work browser and embedded document viewer remain part of the desktop workspace.

Desktop browser tabs run locally on the device that opens them. Project preview URLs must be reachable from that device.

Use **Tot → Connection…** to change the selected address. Saving a new connection restarts this client. The connection window accepts a pairing link or an already-paired host’s exact HTTPS address. The pairing credential is exchanged once and is never saved in the connection address. The app retains only that address and mode in `~/Library/Application Support/tot-desktop/connection.json`. It uses its own Mac browser profile. Do not copy the Linux profile, credentials, or `.env.local`.

A connection failure offers Retry, Change connection, and Close Tot after bounded readiness attempts. Check your private network and whether Tot is running on the host computer. A client connection never starts a replacement server. Expired T3 authorization is renewed through the existing Tot connection controls.

### Worker computers

One Tot host owns the conversation. In **Settings → Host & devices → Where work runs** on that host, add another computer's exact T3 HTTPS address and approve its T3 connection. Finish live updates with that computer's supported orchestration-read pairing code so results can return to the same Tot conversation. Pairing a phone or desktop as a Tot client only grants access to the conversation; it does not make that device a worker computer.

Turn **Local environment** off to send new project work only to enabled remote computers. Tot Chat keeps running, and existing runs remain attached to their original computer. Turning a worker computer off blocks new work without discarding its history. Each assignment uses one worker environment; a second environment is refused before dispatch. A remote project with an ambiguous ID requires its environment ID. The host never treats a remote checkout path as its own local files, Git checkout or changelog.

Browser tabs run on the desktop computer. A manually entered `localhost`, `127.0.0.1` or `::1` address opens that computer's own server, independently of the selected Tot host. Linux host loopback listeners remain unavailable from a Mac client. Discovery retains the `tot-project-previews-v1` service-host identity and disables those automatic choices for remote clients. Enter an already reachable authorized private preview URL when one exists. No address rewriting, forwarding, proxy, or port exposure is provided. Files and Changes remain views of the authorized Linux checkout.

## Mac signing and Linux installation

Use the signed and notarized Mac release. If Gatekeeper reports a problem,
keep the exact message, confirm the selected build and follow
[Apple's app opening guidance](https://support.apple.com/en-us/102445).
Development artifacts have separate validation requirements.

On Linux, the installer checks the archive, manifest and AppImage hashes.
It writes a managed launcher under `~/.local/bin` and a desktop entry in
your user applications folder. Unrelated launchers are preserved. In-app
updates use the AppImage directly.
## Standalone client for development

The standalone Rune client can connect to an existing host. To build, verify and install that separate client when authorized, run the matching commands below.

```sh
bun run desktop:rune:build
bun run desktop:rune:verify
bun run desktop:rune:install
```

The standalone client writes its archive and checksums under `out/install-rune/<target>`. Its Mac bundle identifier is `com.hapwi.tot.rune`. Production Tot uses `com.hapwi.tot` so existing installations can update in place.

## Linux display and media

The default Linux app embeds Chromium and does not require WebKitGTK. To select the display backend explicitly, start Tot with `TOT_RUNE_WINDOW_BACKEND=x11 tot-desktop` or `TOT_RUNE_WINDOW_BACKEND=wayland tot-desktop`.

### WebKit compatibility builds only

Build Rune with `--no-default-features --features linux-webkit,blood-orb` to use the older browser. This configuration requires system WebKitGTK 4.1 and GTK 3. On Ubuntu, install `libwebkit2gtk-4.1-dev` to build it.

Tot embeds the Work browser on X11, XWayland, and supported native Wayland sessions. Tot still selects X11 when the launch environment provides a reachable `DISPLAY`. On native Wayland, Tot checks whether the compositor and graphics driver can display the embedded browser. If the check fails or the session advertises a touchscreen at startup, Work uses a separate **Tot Browser** window. Both modes use the same device-local WebKit profile and browser tools.

Click a page in the embedded browser to give it keyboard focus. Moving the pointer away does not give focus back to Tot. Click a Tot control or press **Ctrl+E** to leave the Work area.

To select X11 explicitly, start Tot from your desktop session with `TOT_RUNE_WINDOW_BACKEND=x11 tot-desktop`. The launcher must inherit a working `DISPLAY`, and the override fails if X11 is unavailable. Use `TOT_RUNE_WINDOW_BACKEND=wayland` to select native Wayland instead. This does not override the embedded browser's capability check.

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

Desktop packages are built on [GitHub Actions](release-policy.md#development-and-delivery). For local testing, use [Tot Dev](development.md#run-tot-dev).

## Direct update delivery

Use **Settings → Updates → Download all** to download and verify Stable and Latest updates without restarting. An eligible hosting desktop prepares its own package. When you confirm **Update all**, the connected host restarts first. Linked computers update together once Tot verifies host recovery. A separate desktop waits for its own download and for the hosts to recover before restarting. Cancel or discard a remote preparation from that computer’s update card. If the hosting app exits before installation, prepare its files again.

Remote preparation needs a compatible Tot host and hosting desktop. A Latest host needs a running controller that can verify its signed snapshot. Older controllers may need a local update first. Preparation uses the existing package and signature checks. Installation still checks for active work.

New desktop clients download their own platform's update directly from GitHub. When an update needs authorization, the selected Tot host supplies short-lived GitHub CDN URLs. Pairing cookies and the host's GitHub token are not sent with file downloads. Update the host as well as the client to enable that authorization endpoint. Older clients retain their existing update path for their first upgrade.

Linux AppImage updates reuse embedded block maps when available. Mac updates keep one verified ZIP and block map to reuse unchanged ranges on subsequent updates. Missing/corrupt caches, older releases without differential metadata, or failed range downloads fall back to a direct full download. Verification and unpacking have distinct status text; install and restart still require a second click. These changes do not add Intel Mac, Linux arm64 or Windows packages, change signing, or update a remote host automatically.

### Group repositories for one worker

In **Settings → Projects**, add the repository folders on the connected host, then choose **Group repositories** and select the members. The group appears as a project. Its workers receive independent checkouts of each repository under one working directory, starting from committed revisions. Each member has its own Git history and branch. To use the same group on another host, register the corresponding repositories there and group the same members. Matching Git remote identities give the group the same identifier across hosts. Repositories without a network remote are local to their host.
