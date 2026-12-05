# Desktop update channels

Stable follows Tot's published, versioned GitHub releases. Latest follows the newest
verified snapshot available for your desktop platform. A snapshot retains the
package version from main and adds an exact source commit. A new Git commit, a
draft release, and an Actions artifact on their own do not offer an update.

In Rune desktop, open **Settings → Updates** and select **Stable** or **Latest**.
The choice is local to that computer. It changes what Tot checks for, not what
is installed. The desktop displays its installed version and commit. When a
snapshot is available, download it and confirm **Install & relaunch**.
If this desktop also runs the Tot host, the controlling desktop updates the
bundled host through its existing update boundary. Active work, instance and
conversation checks still apply. A paired desktop updates itself only.
Remote host and fleet commands remain versioned Stable operations and cannot
select or activate a snapshot. A host tracking Latest rejects new remote Stable
update requests until its controlling desktop switches back.

## Switching and recovery

Switching channels clears any prepared update from the old channel. Installing a
snapshot with the same package version is allowed when its verified source commit
is newer. Returning to Stable does not downgrade the application or its state.
Tot waits until a published Stable version is newer than the installed base
version. If you need to return sooner, retain the working installation and use a
separately authorized recovery with a compatible pre-update backup. Do not point
an older host at a database after a newer binary has migrated it.

The desktop uses the existing same-filesystem swap and launch-health check.
A failed launch restores the previous desktop artifact when the helper can do
so. The host installer independently restores its previous service when its
activation checks fail. If the new host succeeds but the new desktop fails to
reopen, the desktop rollback does not roll back the host or its database.
The coordinated request completes only when the running host and reopened
desktop both report the selected snapshot commit. A cross-process,
post-migration rollback is not part of the updater.

## Snapshot trust and distribution

| Platform | Snapshot and client check |
| --- | --- |
| Linux x64 | The signed catalog binds the manifest, ZIP, and AppImage by exact name, byte count, and SHA-256. The Rune updater verifies the chosen payload, layout, and native executable before staging it. |
| Apple Silicon | The signed catalog binds the ZIP and manifest. The app also needs the installed Tot bundle identity, the same Developer ID team, and Apple notarization. The staging gate checks the sealed signature and Gatekeeper. |

The catalog is a size-limited JSON envelope with a base64 payload and an Ed25519
signature over the original payload bytes. The payload names the exact main
commit, first-parent position, base version, platform, file sizes, digests, and
expiry. Rune trusts only a public key and HTTPS base bundled at build time. The
feed does not supply a new key or URL. Clients send no Tot or GitHub credentials
and follow no redirects. Before offering a newer snapshot, Rune probes the exact
manifest and installable payload to confirm they are available at the declared
sizes. It verifies their complete bytes during download and rechecks the same
signed offer at confirmation, so withdrawing the pointer also blocks an
already staged update. The installed build
and the highest accepted order stored locally prevent a feed from silently going
backwards. A signed pointer expires after at most seven days, so a cached
pointer cannot offer an old build indefinitely on a fresh installation.

An operator must provision the HTTPS distribution base before enabling Latest.
Use a private network endpoint if the artifacts are private. Build clients with
`TOT_SNAPSHOT_BASE_URL` (a trailing slash is required) and
`TOT_SNAPSHOT_PUBLIC_KEY` (the unpadded base64url Ed25519 public JWK `x` value).
Protect origin and public-key variables along with the signing environment.
Key or origin changes require a trusted bootstrap build. A client that does
not have this configuration stays on Stable.

The existing **Tot release** workflow accepts a manual `snapshot` input.
Use it from main with `releaseTag` and `verifyMacVersion` empty. This stages
Artifacts on the private workflow only. Each target must pass package verification
and an isolated startup check before `scripts/desktop-snapshot.ts` signs its
descriptor using the protected `TOT_SNAPSHOT_SIGNING_KEY`. macOS signing
and notarization use the same credentials as Stable. Parallel build jobs can
finish independently. Neither a successful job nor downloading its artifact
changes Latest.

After separate authorization to distribute that exact run, copy each platform's
versioned files to `snapshots/<sequence>-<commit>/` below the configured HTTPS
base. Do not overwrite existing bytes at these immutable paths. Verify remote
bytes against the signed descriptor, verify HEAD returns the actual manifest and
installer sizes without redirects, then replace that platform's
`latest-<target>.json` last and atomically. Do not move a pointer backwards.
Keep Linux and Mac files in a shared snapshot directory if they come from the
same commit, but promote each platform independently. Do not reuse a stable
tag, installer URL, or versioned GitHub release to publish these files. A
withdrawal removes the affected pointer and publishes a correction at a later
main commit rather than replaying a previous pointer. This workflow does not
publish the pointer, start builds on merge, deploy code, or install an update.

## What a smaller update would save

A differential download saves client bandwidth, not the publisher's need to
build and verify the target. Tot's legacy Electron paths already have a Mac
ZIP blockmap and a Linux AppImage map. The native Rune updater in this change
downloads the full verified package. T3 Code's current Electron updater switches
feeds and has differential fallback. Its downgrade guard also considers the
server schema. Tot keeps these concerns separate from the native bundle layout
and never applies a delta directly to an installed app.

A future native delta can reconstruct the exact target in staging from a
verified prior artifact and changed byte ranges. The complete result still
needs the signed descriptor, expected hash, same platform checks, and a full
download fallback. AppImage bytes include a compressed filesystem. A ZIP
contains compressed streams. Small source edits may still change many package
bytes. Measure on actual consecutive artifacts and the intended storage before
adding a native delta downloader.

Mac app resources are sealed by code signing. Replacing a web asset, JS bundle,
or binary in the installed app would invalidate that signature. Changes to Rune,
Swift, or native dependencies need compiled artifacts. Replacing only host or
PWA assets would need a separately signed payload, a compatibility contract, and
its own activation and rollback path. That is a separate delivery model, not a
way to treat arbitrary source merges as installable. Build caching and batching
selected main commits can reduce publisher work. Neither changes which bytes
the client is allowed to install.

References: [Apple code signing](https://developer.apple.com/library/archive/technotes/tn2206/),
[electron-builder differential updates](https://www.electron.build/docs/features/auto-update/).
