# Public conversation sync, development build 53

Work is isolated on `fix/ios-public-message-sync`, based on `efe62773`. Failing-first tests are committed in `fc1d523d`; implementation is `75fafe032bf2dfa96d16c5b63a6e5e6e0f6c60e0`. PR [301](https://github.com/hapwi/tot/pull/301) is open and must not be merged without the user's instruction. No general release is authorized. The shared main checkout and its concurrent launch-demo work are untouched.

## Cause and correction

Desktop renders the canonical main conversation. Native iOS reads a durable host mirror. That mirror accepted only runless worker facts with an execution assignment, excluding persona replies, public background summaries and proof messages. The legacy live feed requires an active model run and therefore could not recover these runless facts either.

The mirror now accepts public assistant facts from the exact current main thread without inventing execution work. It retains canonical message IDs and timestamps. The first state/history read performs one coalesced, retryable historical backfill per session identity, including facts from before this update. Ordinary live message updates use the same mirror and normal message invalidation. Private threads and partial facts remain excluded. Backfill never dispatches, resumes or answers anything.

Native replies only group while consecutive. A reply after an intervening user message retains its later position; activity is represented once per work item. Persona markers become a named byline. The persona catalog follows revision invalidations and resets on host change. A disjoint newer message window resets the paging boundary to fill the missed gap while retaining already loaded content. Connection settings expose only the nonsecret endpoint and instance ID for verification.

Proof-message text is restored. This change does not add a new native renderer for canonical proof attachments. Existing privacy, approvals and internal-tool filtering remain.

## Focused checks

Commands run from the isolated source checkout unless a Mac directory is stated. Exact expanded commands, private identity evidence and native transcript chunks are retained in ignored `Evidence/sync53-exact-run-handoff.json`. This shell does not expose provider command-item IDs; no proof IDs are invented.

```sh
node --test --test-name-pattern 'public conversation facts' test/tot-native-orchestration.test.ts
```

Baseline failed with `act-as-reply:fantasy-run must exist once in native history`, `0 !== 1` (native `93250c`). After the fix, all three selected cases passed, zero failures (`16479e`). They cover repeated delivery, no fake work, private/partial exclusion, old-fact backfill, retry and concurrent read coalescing.

```sh
Tests/run-protocol-checks.sh --public-message-sync
```

Run on the Mac from `~/Developer/Tot-iOS-sync53`. Baseline exited133 at the chronological steering-reply assertion (`0e10fe`). Final run exited0 (`0fc246`) with:

```text
Public native messages: chronological steering replies and persona content passed
Native thread cards: exact result/run ownership, environment, fact provenance and working-pill transitions passed
Completion chronology: live and restored runless worker facts follow newer conversation, preserve message identity and expose summaries: passed
```

```sh
node apps/native/Tools/verify-public-message-sync.mjs
node --check src/server.ts
git diff --check
```

Passed (`6e9b7c`). The real-record probe opens only the known Tot canonical message table read-only and projects scoped public facts into a temporary isolated store. It does not read credentials or change the live host. It verified24 public facts, including eight existing Fantasy Manager replies, with unchanged text/time, zero duplicate rows and zero execution work created. All eight changed native product/build files matched the Mac signing source (`df8c92`).

Required CI passed at implementation head, run [41393446452](https://github.com/hapwi/tot/actions/runs/41393446452), job125109585740 (`e69098`). No check bypass or merge was performed.

## iPhone delivery

Final signing ran in the logged-in Mac Terminal:

```sh
xcodebuild -project Tot.xcodeproj -scheme 'Tot iOS' -configuration Release -destination 'generic/platform=iOS' -derivedDataPath DerivedDataDevice -clonedSourcePackagesDirPath ~/Developer/Tot-iOS-20261031/DerivedDataDevice/SourcePackages -disableAutomaticPackageResolution -allowProvisioningUpdates build-for-testing
```

Build succeeded, signed exit marker0 (`09c569`). The native source, DerivedData and logs use the isolated Mac staging directory. No simulator was started.

The existing draft export was denied by iOS (native `7b07f1`), so no pre-install draft equality is claimed. The normal in-place install used the same bundle/signing team, after checking signature and numeric build53. No uninstall, data clearing, keychain replacement or new pairing was used.

```sh
xcrun devicectl device install app --device iPhone DerivedDataDevice/Build/Products/Release-iphoneos/Tot.app --json-output /tmp/tot-sync53-install.json
xcrun devicectl device info apps --device iPhone --filter "bundleIdentifier == 'dev.tot.native'" --json-output /tmp/tot-sync53-info.json
```

Installation succeeded (`f2f863`). Independent inventory confirmed `dev.tot.native`, version0.6.0, build53 (`796654`).

Physical host/draft verification is prepared in `PhoneViewportTests/testPairedHostIdentity`; persona history/reopen verification is in `testPersonaHistoryReconnect`. They use the existing sign-in and never send a message. The initial identity attempt did not execute because Xcode reported `Unlock iPhone to Continue`. The exact owned test process was stopped after277.675 seconds rather than leaving an unattended launch; exit75 / `TEST EXECUTE INTERRUPTED`, native `32d3dc`. No host/backend process was changed. The prepared identity test additionally requires a fresh Connected state, not only the saved pairing. An installed build alone does not prove host identity, retained draft equality or restored missing replies. Final device outcomes belong in the exact-run handoff.

## Activation gate and reporting

The existing Linux host remains at0.5.0 with the old mirror. Installing phone53 cannot repair that host-side omission. The user has not yet approved activating the scoped host correction or restarting that service. Their question about whether mobile is another host was clarified; it was not treated as approval. No backend restart, host activation or general release has occurred.

A `needs-input` report for host activation returned HTTP422 (`a4fa9e`). It was not retried. The source result, this reporting error and any subsequent physical blocker must remain in the final handoff. Native reports grant no approval and do not prove completion.


## User hold and unlocked-device follow-up

The user explicitly declined a separate host activation. All host changes, merges, publication and further app installations wait for the combined release/install. Phone53 had already been installed under the earlier explicit authorization. It was not reinstalled after the hold. No host or backend service was restarted.

After the phone was unlocked, physical checks used Xcode's documented `UseDestinationArtifacts=true` mode. The generated run file excludes local app/test-host/bundle paths and names the existing destination bundles instead. Xcode therefore installs neither the application nor the test runner. An initial run-file format mismatch (version1 versus version2) produced no test bundles, exit70; corrected configuration uses the observed version1 schema.

The existing runner's identity case reached Connection settings. Its first assertion failed because iOS exposes the value as `Address, https://...`, rather than just the address, exit65 (`660e96`). The actual device recording was exported and inspected. It shows the same host endpoint and instance as the host API, Status Connected, Last synchronized3sec, and Backend version0.5.0. This establishes that the phone uses the same host; it is not a separate mobile backend.

A second destination-only run supplied the literal observed accessibility labels. It verified both exact host fields and printed `TOT_PHONE_HOST_VERIFIED`, then failed when the older runner tried Done from the nested Connection page (`7f0ccf`, extraction `ba4c1b`). The source test now accepts the two normal LabeledContent representations, checks a fresh Connected state and returns to Settings before Done. The corrected runner cannot be installed while the user's installation hold remains. Do not call that entire automated identity case passing.

The existing `PhoneViewportTests/testFinishedResultHistory` passed on the actual installed phone in destination-only mode. One case, zero failures,20.927sec (`0df599`), bundle `Evidence/sync53-phone-draft-existing.xcresult`. It verified an existing completion and actions, retained composer value through full process reopen, and the saved pairing remained usable. No message was sent. This verifies post-install draft preservation across reopen; it does not establish pre-install versus post-install byte equality, since iOS denied the earlier export.

The missing persona response itself remains absent on the unchanged host. End-to-end persona/live-backfill acceptance must wait for the user-authorized combined host update. Source checks and the real-record isolated projection pass; they are not delivery evidence for that held change.
