# Release and test timing notes

## Where the release time went

[Stable 1.21.0](https://github.com/hapwi/tot/releases/tag/v1.21.0) used local native builds. The first draft was prepared at 09:09:24 UTC and publication completed at 09:22:52 UTC. The Linux harness found an actual prompt-budget regression on the first attempt. Source was corrected in [#1702](https://github.com/hapwi/tot/pull/1702), so both platforms needed new exact-source packages. This 13m 28s interval starts at draft preparation and excludes earlier work. It is not a baseline for a 20-minute release.

| 1.21.0 final attempt | Observed work |
| --- | --- |
| Local Linux | Focused harness 73.46s and Cargo 110s, in series. Vite reported 2.69s. The verified receipt was written at 09:18:13 UTC. |
| Local Mac | Cargo 37.02s and Vite 1.16s. The notary submission archive was started at 09:15:30 UTC. Apple accepted the submission and the ticket was stapled before the 09:17:31 UTC build receipt. Those two timestamps bracket about two minutes of work, including packaging and checks. They do not isolate Apple queue time. |
| After both native receipts | Publication followed 4m 39s later. The release logs show additional scoped checks, Mac file transfer, draft uploads, and digest verification in this interval. The exact time attributable to each step was not recorded. |

[Stable 1.20.1](https://github.com/hapwi/tot/releases/tag/v1.20.1) also used local native builds. Its first draft to publication took 9m 30s, with the Linux build log complete more than three minutes before the Mac build log was collected. These examples suggest keeping the two native machines independent and transferring each platform after its required checks rather than waiting to start both transfers together. Do not rerun a check already proved at the same commit and configuration unless the next check answers a different question. A source correction still invalidates both packages.

GitHub's [manual release workflow](../.github/workflows/release.yml) already runs a Linux/Mac matrix after exact-source draft preparation and waits for both verified uploads before publication. The [manual harness](../.github/workflows/harness.yml) is not a second automatic PR gate. [Latest snapshots](../.github/workflows/latest-snapshots.yml) are separate and cannot publish Stable. The [recent manual release attempt](https://github.com/hapwi/tot/actions/runs/45340255798) stopped before packaging. A [successful November run](https://github.com/hapwi/tot/actions/runs/43065926985) measured 5m 26s overall on older packaging and cannot quantify current native CI or signing time. Both manual builds and snapshot builds use `release-verify.ts`, so they also benefit from the Linux verification change when they run.

## What changed and what stays required

- Local Linux starts the existing milestone/focused harness alongside desktop and AppImage packaging after the web build and frozen backend dependencies are ready. Both must finish successfully before verification, isolated startup, or a receipt. On failure the other lane drains while the release lock remains held, so a failed harness can still cost a package build. The Mac path stays sequential within its already independent lane.
- Linux extracts the full ZIP once. `unzip` checks entry CRCs during extraction. The verifier still checks archive and AppImage digests, inventories entries, validates packaged identities and the Linux feed, and checks the extracted executable. A separate smoke gate still starts the real AppImage. Mac keeps the separate ZIP check and updater-compatible `ditto` extraction. Developer ID signing, Apple acceptance, stapling, verification, blockmap checks, and publication gates are unchanged.
- Reuse locked dependency downloads and compiler caches on designated idle build machines. Use matching toolchains, lockfiles and target architectures, and check the checkout and cache locks first. Local package reuse must also match the exact source, clean build state, version and platform. This change rejects dirty backend artifacts. It does not introduce cross-commit reuse of output directories, native binaries with embedded source identity, signed packages, receipts, or installed app files. Actions already caches Go dependencies. No new GitHub caches or workflow runs were added to infer a speedup without current runner evidence.

## Matched checks on Linux

Node 26.14.0 on the same 24-logical-CPU host, with matching cached dependencies and task-owned temporary paths. Main was `ba173e5f2da59d34af87332d32b8034ebeffabce`. The measurements interleaved main and candidate. The host was shared, so ranges include normal load variation. No packages were installed for these checks.

| Measurement | Main median (range) | Candidate median (range) | Work verified |
| --- | --- | --- | --- |
| Three focused test files, five runs per side | 9.95s (9.51–11.02) | 1.26s (0.99–1.53) | `http-keepalive`, `desktop-window-chrome`, `plugin-details`, with `node --test --test-concurrency=1`. Four cases passed each time on main and three on the candidate. |
| Linux asset verification, five runs per side | 7.26s (7.08–7.76) | 4.93s (4.22–5.36) | Timed `verifyReleaseAssets` with the same 1.21.0 Linux ZIP and AppImage on each run. All returned the exact release version, source and target. |
| Linux release lane sample, three runs per side | 25.75s (24.43–29.94) | 15.30s (13.84–16.26) | Ran the real AppImage packer against the same unpacked 1.21.0 payload and the same 27 focused cases from `build-cleanup`, `release-retry`, `desktop-build-native`, and `local-release`. Main order ran them in series. The candidate used `buildLocalPackages` to overlap them. |

All 27 cases passed on every lane run. Including asset verification and a separate Linux feed SHA-512 check in the timed path changed the median from 34.20s to 20.09s. Packaging cost about 12–17s per run. Overlap moved the wait from the sum of packaging and tests to the slower of the two, even though the tests took longer while running alongside packaging. The fixture reuses built desktop bytes on both sides. It does not measure Cargo, the full release harness, the Mac signing path, network transfers or end-to-end shipment. The final repack also passed the real `release-smoke.ts linux-x64 --local` entry point with isolated state. The malformed ZIP fixture recomputes the outer digest and still fails on an internal CRC mismatch.

The published 1.21.0 Mac ZIP and blockmap also passed the Linux-hosted archive and metadata verifier. That did not run macOS `ditto`, `codesign`, notarization, or the Mac startup smoke check.

The test timing mostly removes a fixed seven-second sleep. The new loopback test observes the control socket reaching its idle timeout, verifies the production host exceeds the tool client's idle window, and confirms reuse of the host connection. The old Mac chrome snapshot just matched strings. The workbench browser fixture still covers the selectors and layout. Plugin details retains its pending-read, refresh, timeout and recovery assertions without importing three component modules just to check their export types. The web build already traverses these settings components. The viewport unit test no longer repeats identical calls to a pure function as if they were a focus/dismiss sequence. Its distinct stale offset check remains, and the combined viewport unit and stateful hook check passed all nine remaining cases. The browser heartbeat and service shutdown deadlines cover real behavior and were left alone.

[PR #1684](https://github.com/hapwi/tot/pull/1684) removed 15 cases and improved fixtures before this work. Its 101.1s to 49.3s result was a separate eight-suite sample. Neither it nor this check estimates whole-suite runtime or a change in flakiness.

## Follow-up test audit

Before the follow-up, this PR removed two cases and added one release-ordering case. The fast three-file sample mainly reflected the shorter keep-alive fixture. It did not show a large drop in test count.

The follow-up removes **39 of 209 registered cases (18.7%)** across `fileLinks`, `path`, `markdownLinks`, and `image`. All were exact duplicates of direct tests that remain in the owning suite. Including the original changes, the JavaScript and TypeScript suites lose 41 cases and gain one, for a net reduction of 40.

| Duplicated cases removed | Retained coverage |
| --- | --- |
| 8 file-URL cases and 7 file-position cases in `markdownLinks` | The same vectors and assertions remain in `fileLinks`, including UNC and Windows URLs, one-time decoding, invalid URLs, and position precedence. Markdown parsing and link resolution cases still run. |
| 5 basename cases and 18 relative-path cases in `markdownLinks` | The same vectors remain in `path`. Five distinct root-equals-workspace rows moved there, so both suites' full set of path inputs is retained. |
| 1 image fallback case | The remaining test still uses both identical legacy attachment inputs. Explicit non-image types still override misleading filename extensions. |

Five alternating runs with the same cached dependencies ran `vp test run` on those four files. Every baseline run passed 209 cases, and every candidate run passed 170. Vitest's reported duration went from a median of 520ms (469–752) to 485ms (468–582). The ranges overlap and setup and transforms dominate this sample, so it does not establish a reliable speedup. A source comparison also checked the exact retained helper cases and the union of relative-path vectors.

The static scan parsed 1,268 tracked TS/JS test files under `test`, `backend`, and `web`. It compared 6,843 recognized test call sites on main for identical bodies, literal-table rows, and repeated assertions against the same imported helper. The candidate has 6,835 recognized call sites. Titles and structurally similar cases were leads to read, not proof of redundancy. Tests with similar names that exercise different provider payloads, schema boundaries, or activity projections stayed. Call sites are not runner totals, and the scan does not establish semantic equivalence for every file, expand dynamically registered suites, or cover Rust, Swift, Go, or vendored tests. This is a meaningful cut in one audited cluster, **not evidence of a massive repository-wide reduction**.

## Native follow-up

The native source inventory identified 478 Tot Rune Rust test functions, including 25 explicitly ignored fixtures, 67 Swift XCTest UI methods, 10 Swift standalone check files, and 3 Go tailnet tests. Rust platform conditions mean not all declarations are registered in a Linux binary. The audit compared exact and structurally similar test bodies and examined representative timing, external-reference and release-safety tests. It did not review every assertion, the vendored Rune test suite or every physical-device scenario.

- Removed two Swift XCTest methods, taking the UI inventory from 67 to 65. Both launched only Safari on a manually prepared public site and skipped without an opt-in flag. Their historical runs took 2.613s and 8.126s respectively. Those figures are not current suite savings. The same two Tot browser tests remain, and the original file and the edited file both typechecked with the iOS Simulator 27.1 SDK. No simulator or phone was used. The historical [manual comparison](../apps/native/FOLLOWUP-HANDOFF.md) remains documented.
- Kept the long iOS review and performance scenarios. Historical runs of `testReviewBuild` and `testLiveHistoryEditingAndScrolling` took 147.979s and 43.132s. They exercise real app history, keyboard and relaunch or collect profiling evidence. The 12-second idle period in the performance case is part of the capture, not a test completion wait. The three Go proxy tests also stay. They cover distinct request rewriting, early SSE delivery and duplex upgrades.
- The Rune slow-update fixture now holds a real loopback response until it has checked six pending frames instead of sleeping for 500ms. The live-pages fixture waits for the real background result's wake signal instead of polling for a fixed 100ms after each response. It keeps the in-flight duplicate and inactive-read checks. In five alternating Linux debug runs, both cases passed every time. Test-binary duration, excluding compilation, fell from a median of 3.98s (3.57–4.18) to 2.49s (2.40–2.66). Both binaries listed 460 tests. Three related fixtures for updater retry, Mac signature metadata, and the AppImage manifest also passed. These are loopback and artifact-validation fixtures, not a signed native release run.
- Removed Vite and React startup from the plugin-detail unit test. Node loads the same production TypeScript loader, and the pending-read, deadline, refresh, failure and retry assertions stay. All five paired runs passed one test per side. Median Node test-runner duration was 844ms (736–2,221) before and 227ms (198–276) after on the same shared Linux host. This is fixture startup savings, not a test-count change.

Across the PR, 43 cases were removed and one was added. Two of the removals were normally skipped. The measurements support a targeted reduction in duplicate cases and fixture waits, not a massive drop across the repository or a whole-suite runtime claim.

## Paired Stable 2.27.0

The [2.27.0 release](https://github.com/hapwi/tot-releases/releases/tag/v2.27.0) ran from 03:00:15 to 03:21:27 UTC on December 14, 2026. The verified Linux upload began at 3m 24s while the Mac was still building. Both builds and the Linux upload were complete at 14m. Mac transfer and upload finished at 18m 12s. Final verification and publication finished at 21m 12s. The public mirror reused local copies checked against the private release, avoiding another download of 1,491,623,453 bytes.

The successful 2.26.0 attempt took 26m 10s from log creation to the final write, excluding earlier attempts. The observed reduction was 4m 58s (19%). This compares two runs. Compiler caches, upload throughput and Apple processing times can vary.
