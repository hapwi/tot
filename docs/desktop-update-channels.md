# Desktop update channels

Stable follows Tot's published, versioned GitHub releases. Latest follows the newest
verified snapshot available for your desktop platform. A snapshot retains the
package version from main and adds an exact source commit. A new Git commit, a
draft release, and an Actions artifact on their own do not offer an update.

Set `totRelease.nextStable` in the root `package.json` to explicitly name the
next Stable target (for example, `2.30.3`). Eligible new Latest snapshots
then show `2.30.3-latest.YYYYMMDD.HHMMSS` in local Updates, using the package's
UTC build time. This is a preview label, not a release or installer version.
The snapshot carries the label with its exact build; changing the target later
does not rename older snapshots, and renewing a pointer does not change the
build time. Older apps, feeds and artifacts continue to use the original
package version. When Stable ships or plans change, update the target
explicitly; there is no automatic version bump.

In Rune desktop, open **Settings → Updates** and select **Stable** or **Latest**.
The choice is local to that computer. It changes what Tot checks for, not what
is installed. The desktop shows its build label instead of a commit hash. When a
snapshot is available, download it and confirm **Install & relaunch**.
If this desktop also runs the Tot host, the controlling desktop updates the
bundled host through its existing update boundary. Active work, instance and
conversation checks still apply. A paired desktop updates itself only.
**Update all** also checks linked desktop environments. Each uses its own
selected channel and only offers updates it can install. A Latest host needs a
compatible, running controlling desktop: it verifies the signed platform feed
and installs that exact version, build sequence, and commit. Hosts without
that capability can still use their normal Stable path; a Latest host never
falls back to Stable just because its controller is unavailable. Review the
affected environments before starting. The host restarts first. Once Tot verifies
its recovery, linked computers install in parallel. A separate controlling
desktop restarts last. A
Latest desktop already on a build without remote-update support must first
update locally. This does not install or update the iPhone app.

## Switching and recovery

Switching channels clears any prepared update from the old channel. Installing a
snapshot with the same package version is allowed when its verified source commit
is newer. If the installed build is Latest, choosing **Stable** checks the current
published Stable release even when its version number is the same or lower.
Choose **Download Stable**, then confirm **Install & relaunch**. Tot displays the
installed build separately. Selecting Stable does not mean the switch succeeded.

On a paired desktop this replaces only the app on that computer. The connected
host keeps its version, update channel, and databases. **Update all** can update
an eligible host on its existing channel; it does not switch anyone's channel. On the computer that hosts Tot, use the desktop that owns
the host updater. It continues to report its installed Latest identity until a
Stable app reopens. Remote controllers cannot use this path to downgrade a host.

A hosting desktop can return to a verified Stable build of the same source
commit and version. A newer Stable version is eligible when its verified manifest
and payload place it later on main than the installed snapshot. Missing
provenance, an older source, and a same-version release from another commit do not
establish compatibility. Tot also requires the local app, host and native
engine to agree on their source. It reads the native database's actual migration
IDs **and names** and checks them again against the target build using the
installer's private database snapshot. A missing or divergent history blocks
the change. The Tot app's own `tot.sqlite` uses inline schema and JSON-setting
migrations without a comparable revision ledger. An equal Tot Chat migration
number cannot prove that an older Tot host can read both stores.

Both desktop channels keep the existing same-filesystem swap and launch check.
A failed launch restores the previous desktop artifact where the helper can do
so. The host installer checks the same instance and conversation, honors active
work and decisions, and restores the previous service and database snapshots if
host activation fails. A successful host activation followed by failed desktop
launch is different. The old app may come back while the compatible newer host
remains active. Tot does not point an older host at a migrated database or
restore a stale database over a successful host. Completion requires the host
and reopened desktop to report the exact target source, version and Stable app
identity.

### Recover a host that cannot switch

Keep using Latest if you need your current conversations, work, and settings.
Choose **Latest** again in Updates, or wait for a published Stable release that
includes the required changes. Tot neither deletes data nor installs a different
build when a preflight check refuses the switch.

If you must return sooner, arrange an offline backup and test the restore before
changing your live host:

1. On the hosting computer, locate `installation.json` under
   `${XDG_DATA_HOME:-$HOME/.local/share}/tot-host` on Linux or
   `~/Library/Application Support/tot-host` on Mac. Use its `dataDir` and
   installed `root` rather than assuming a default profile. Keep this file
   private. It may contain environment settings.
2. Finish active work. Shut down the desktop and both host services
   (`tot-local.service` and `tot-chat.service`) before copying. Verify that no
   process still writes either store. Take a private, complete copy of the state
   directory, the host installation directory, and any separately configured
   engine data directory. For a normal installation the engine is under
   `dataDir/chat/backend-data`. Preserve `tot.sqlite`,
   `userdata/statev2.sqlite` inside the engine data directory, and their SQLite
   sidecars if present. Keep the matching signed Latest desktop artifact and
   device connection profile for recovery.
3. Only restore a **separate backup taken before the incompatible change** into
   an isolated host profile with its matching verified Stable build. Do not
   reuse the live host's service or listener, pair existing devices to the test,
   or let the isolated copy run scheduled work or send queued messages. Verify
   both histories and the expected instance without overwriting the Latest
   copy. Recent work after that backup will remain only in Latest. If no
   compatible backup exists, do not open the current data with an older host.
   The supported path is to stay on Latest until a compatible Stable release.

The installer's temporary rollback copies are not a retained user backup.
A successful host activation removes them. The update screen never restores a
backup automatically to get around a compatibility refusal.

### Comparison with T3 Code

| Step | T3 Code (read-only reference, `/home/hapwi/github/t3-tot-checker`) | Tot Rune |
| --- | --- | --- |
| Choose and review | About → Update track opens a Stable or Nightly review with this app, hosted environments and connected machines. It marks unsupported targets and supports retrying a partial switch. | Updates keeps one installed app, shows what is actually installed, and separates downloading from install confirmation. It never switches paired hosts or fleet targets. |
| Resolve the target | T3 selects the release feed for the requested track and pins a version floor from the compatibility check. Electron's downgrade flag is temporary for the guarded check. A same-target track change can save its preference without restarting. | Tot treats a verified snapshot and a published app as different builds even at the same version. Only an installed snapshot returning to Stable can bypass the desktop version filter. There is no global downgrade flag. |
| Verify the package | Electron checks the chosen feed and downloaded update through its normal updater. The application pins the checked track and version before using the prepared update. T3's service launcher pins and preflights a staged server runtime separately. | Stable uses GitHub's published release asset tickets, manifest and SHA-256 checks. Latest also binds exact assets to an Ed25519 catalog. Rune checks the embedded source, safe layout and executable. Mac requires the official `com.hapwi.tot` identity, the installed Developer ID team, a valid signature and notarization/Gatekeeper. Linux keeps its AppImage or bundle checks. |
| Protect live state | T3 checks the target's migration head when planning, repeats the check on the server and runs staged service preflight against the real migration records. It rejects unknown or conflicting migrations and handles its known preview-history reconciliation. | Tot checks the actual native ledger and the candidate's migration list, and requires same-source or verified forward host code. Equal native schemas do not prove that an older build can read Tot's separate state. |
| Install and recover | The desktop prepares and commits through Electron. The managed service launcher backs up the database, starts a trial, and restores the backup and prior runtime on trial failure. Successful commitment retires the trial backup. | The hosting installer retains its own update boundary, private SQLite copies, identity checks and automatic restoration on activation failure. Rune replaces the desktop separately. A failure after host activation does not roll back live data. |

The references are `SettingsPanels.tsx`, `UpdateTrackSwitchDialog.tsx`,
`DesktopUpdates.ts`, `DesktopRemoteUpdates.ts`, `cloud/selfUpdate.ts`,
`cloud/servicePreflight.ts`, and `serviceLauncher.ts` in the corresponding T3
web, desktop and server sources. Tot borrows the explicit review and repeated
preflight, not Electron feed state or remote track changes. A future true
in-place host downgrade to an older commit needs a versioned contract for both
stores and a way to trial the target and recover both services with their data
before committing either. A migration counter alone cannot provide it.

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

### Building Latest snapshots

**Tot Latest snapshots** checks the exact `main` commit selected by GitHub
Actions at :17 and :47 every hour. GitHub can delay or drop scheduled runs. A later tick checks the current tip without replaying the missed commits.
A queued run whose commit is no longer the tip skips packaging. Once packaging starts,
a verified build can publish even if the tip advances, provided its commit
remains on main’s first-parent history and no newer snapshot has been
published for that platform. Runs serialize
with each other, not with Stable. Use **Run workflow** on `main` only when
authorized to check sooner. Do not build Latest locally.

On the public feed, automatic builds for a new commit wait at least six hours
after the newest publication backing either platform's signed pointer. This uses
the immutable prerelease publication time, not the pointer signing time. A
manual run can check sooner; repairing an incomplete platform or renewing a
pointer for an already-published commit does not start a new six-hour wait.

Scheduled and ordinary manual runs skip both platforms when both published Stable
manifests verify against GitHub metadata, agree on the released source, and that
source has the same Git tree as the selected main commit. If that cannot be
proven, normal Latest planning continues. Signing-only checks bypass the skip.

For private staging, each platform skips an unchanged commit when GitHub records
a successful job and upload for that exact commit and target. On the public
GitHub feed, a successful signed pointer determines what is already delivered. A failed, canceled
or incomplete platform can retry on the next tick even when the other platform
is already current. If GitHub cannot read build history, the check fails before
queuing either build. An authorized rerun of failed jobs uses the original
commit. Successful build history is not proof that the artifact is still
available. Private Actions artifacts are retained for seven days.

Set the `TOT_SNAPSHOT_BASE_URL` and `TOT_SNAPSHOT_PUBLIC_KEY` Actions variables
after choosing the HTTPS distribution base and Ed25519 key. Without them, the
workflow skips packaging. Configure the matching Ed25519 private PEM as the
`TOT_SNAPSHOT_SIGNING_KEY` secret in the main-only `release-signing` Actions
environment. Mac also requires the [Developer ID and notarization secrets](local-releases.md)
used by Stable in that environment. The planning job reads the repository
variables without access to signing secrets. Each target must
pass package verification and isolated startup before the workflow signs its
descriptor and uploads it with its payloads. A Mac build without a valid
Developer ID signature and a stapled notarization ticket fails. Building or downloading an artifact alone does not change Latest; the separate
gated publishing job controls the GitHub feed.

### Automatic public Latest on GitHub

Tot can use the existing public `hapwi/tot-releases` downloads repository for
both channels. Stable continues to use the GitHub Latest release. Latest uses
signed `latest-<target>.json` files on the dedicated protected `latest-feed`
branch. Verified packages are published as separate immutable prereleases with
tags `snapshot-<sequence>-<commit>-<target>` and are never marked Stable or
Latest in GitHub. Built by Pete should continue to read Stable downloads from
the existing GitHub Latest endpoint; no website proxy or separate file
hosting is required.

One-time setup:

1. Protect `latest-feed` against force pushes and deletion on
   `hapwi/tot-releases` and enable immutable releases there before approving
   public delivery. Review that setting before enabling it: it applies to
   future releases in that repository, including future Stable releases.
2. In `hapwi/tot`, set repository variables `TOT_SNAPSHOT_BASE_URL` to
   `https://raw.githubusercontent.com/hapwi/tot-releases/latest-feed/` and
   `TOT_SNAPSHOT_PUBLIC_KEY` to the matching public key. Keep
   `TOT_SNAPSHOT_SIGNING_KEY` and a fine-grained `TOT_RELEASES_TOKEN` in the
   main-only `release-signing` environment. The token is scoped only to
   `hapwi/tot-releases`, with Contents write and Administration read. The
   planning job does not have either secret.
3. On `main`, manually run **Tot Latest snapshots** with `verifySigningOnly`
   selected to test both platforms without uploading artifacts, changing a
   pointer, or publishing a release. Then deliver one authorized signed
   Stable bootstrap with the built-in public key
   and pinned GitHub feed URL. Existing clients do not silently change origins.
   Verify it opens Stable normally and can check Latest.
4. Only after authorizing ongoing public snapshots, set
   `TOT_GITHUB_LATEST_ENABLED=true` as a repository Actions variable. Leave
   it unset for an inactive channel. This setting authorizes the scheduled
   workflow to make signed installer artifacts public without a manual
   upload for each snapshot; it does not pass approval to Stable releases.

The workflow builds each platform independently, verifies its exact signed
bytes, finishes an immutable prerelease, then updates that platform's branch
pointer using the previous file revision. If publication fails, the next tick
can reuse a retained exact artifact. An unchanged current-main pointer can be
renewed near expiry only after verifying the same signature and immutable
release assets. Before withdrawing a snapshot, disable automatic publication
so the next tick does not recreate it, then remove the pointer and publish a
correction at a newer main commit before re-enabling. Never move the pointer
backwards. Apps still verify signed hashes and reject downgrade attempts;
the GitHub transport only permits the official release URL and its verified
GitHub asset CDN hop.

### External HTTPS feeds

Private staging remains compatible with the existing no-redirect HTTPS feed.
After authorization for the exact artifact, copy versioned files to
`snapshots/<sequence>-<commit>/` without overwriting bytes. Verify the live
sizes and hashes against the signed descriptor before replacing each
`latest-<target>.json` atomically. A new feed origin or verification key still
requires a trusted bootstrap. This workflow does not auto-publish to an
external HTTPS origin.

## What’s new

In the Updates settings and sidebar, **What’s new** groups notes under version
headings. Use the wheel or focus the notes and press Page Up or Page Down to
scroll. Stable reads the release catalog through the authenticated Tot host and
shows every published release newer than the installed version through the
offer. Returning to an equal or older Stable build shows that build's notes,
not an invented history of what it replaces. If the host or release does not
supply notes, the panel says so. Shortened Stable notes link to the full release.

Latest labels use the exact package version, first-parent sequence, and short
source commit, for example `2.30.2-latest.2111.ea02cf4`. The signed feed's
verification time is shown separately when available. Labels are for reading; installation still requires
the full verified platform, sequence, commit, and asset digests.

GitHub publishing includes signed history with new Latest releases when it can
establish a verified prior snapshot. The notes come from the changelog between
verified commits, not from commit titles or a guessed range. Older releases
without that history can't retroactively gain it. For an external feed, retain
the signed descriptors of consecutively promoted snapshots for the platform,
including a baseline at or before the history window. With the catalog signing
authority, stage history in a private directory using the full checkout and the
pinned public key:

```sh
node scripts/desktop-snapshot-history.ts linux-x64 /path/to/staging /path/to/promoted-a.json /path/to/promoted-b.json
```

The command authenticates each descriptor, checks the first-parent sequence
and extracts new changelog bullets between the exact commits. The oldest supplied
descriptor is a baseline, so it does not claim notes for an unknown predecessor.
Build artifacts that were never promoted are not publication evidence. Do not
include them or fill gaps with guessed entries.

The command only writes signed, numbered pages under the offered snapshot's
immutable directory. Each page is bound to its exact head and hashes the next
page. With separate distribution authorization, put those pages beside the
snapshot before promoting the pointer. No updater action depends on the pages
being present. If the feed omits the history, a page fails verification, or the
history does not reach the installed build, Tot says what is missing. The in-app
reader loads up to 12 pages of six snapshots at a time. Choose **Load earlier
notes** to continue if more are available.
A previously published pointer cannot reconstruct missing older descriptors.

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
