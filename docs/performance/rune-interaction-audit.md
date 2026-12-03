# Rune interaction and latency audit

## Reference and scope

T3 Tot Checker `59d84c03d6` (#48231) verifies a retained capture index before reusing an unchanged repository's checkpoint. Tot's bundled engine predates that index and its newer multi-repository scopes. Tot borrows the reuse rule, but still stages into its scratch index and compares the exact tree. The T3 client reference also retains bounded thread snapshots and opens them separately from live subscription. Rune keeps its own retained windows and asks the Tot host for conversation messages directly so tool events do not consume those windows. The external T3 activity paging contract is unchanged.

## Invariants and counterexamples

| Surface | Counterexample found | Rule retained and evidence |
| --- | --- | --- |
| Sidebar | The toggle sat alone in the wide titlebar. | One keyed toggle aligns with Tot chat when open and has its own leading gutter when closed. The rail, toggle and panel use the same spring. Runtime checks cover focus, all hit edges, rapid reversals, and reduced motion. |
| Work area | The global controls occupied the same trailing region as the moving Work area controls. | At open rest the global controls end before the Work area lane. At closed rest the lane sits offscreen. With the same interpolating spring, the separation is the interpolation of two nonnegative distances. The window replay tests sample motion and reversal at compact, single-pane and split widths. |
| Updater | Long progress badges compressed names and versions. A scrolled Updates page could hide Check for updates. | A device's identity, version and phase get their own rows. The flyout scrolls details without scrolling its actions away. Settings keeps its check button in a fixed header and keeps the last confirmed results while checking. Existing fixture checks exercise restart ordering, recovery, failure, retry, confirmation and no duplicate starts. |
| Settings | Late read failures could surface on a different page. A version footer repeated on every page, and outgoing page content faded over the next page. | Read errors from Memory, Projects, Personas, Routines, Providers, Host & devices, Apps & connections and shared preferences stay with their pages. Versions remain on Updates. The native settings test navigates all 12 pages, and tab clicks unmount the old view immediately. |
| Thread history | Hidden tool entries used the opening window. Opening two Work area agents in quick succession could cancel the first tab's request and leave it loading. | Rune requests message windows, and independent tab jobs retain exact lookup targets. Recent windows keep earlier pages and do not publish identical reloads. Clock-only catalog reads do not wake the view. Stable Markdown rows reuse their render tree until body, theme or disclosure changes. Tests cover older-page anchors, drafts across views, quiet reloads and independent agent requests. |
| Turn checkpoints | A slow repository or waiting workspace lock could gate provider startup. Identical snapshots still wrote a fresh commit and queried differences. | Baseline preparation has a five-second budget and keeps interruption semantics. Reuse requires the same staged tree and the same HEAD parent. The in-memory hint cannot publish a ref by itself: Git verifies the source ref and HEAD atomically with the new ref. Changed files, new HEADs and stale source refs fall back to ordinary capture. Equal tree IDs represent identical paths, modes and blob IDs, so the same parent and tree need no diff summary. |

## Measurement

A standalone loopback-free Git fixture alternated 16 full and reuse captures per case. It includes staging and durable ref writes, verifies the resulting tree, and keeps a real tracked index separate. These medians measure the checkpoint command sequence, not total provider or app latency.

| Tracked files | Working tree | Full capture | Reuse-aware capture |
| --- | --- | ---: | ---: |
| 50 | Unchanged uncommitted file | 13.90 ms | 8.78 ms |
| 50 | Changed uncommitted file | 13.63 ms | 13.70 ms |
| 5,000 | Unchanged uncommitted file | 82.88 ms | 78.24 ms |
| 5,000 | Changed uncommitted file | 90.87 ms | 90.77 ms |

This is about 1.58× on the small unchanged fixture and 1.06× on the larger one. Warm scratch-index verification is still missing from Tot. The larger fixture remains dominated by the staging scan. These measurements do not support a 100× claim or establish a speedup for external providers, cold installations or the whole app. This is a bounded audit of the listed interactions and fixtures, not a proof over every OS input, permission state or device.

A separate Linux Rune headless comparison used the parent and candidate debug binaries, the same 48-message fixture, the same typing sequence, and two interleaved runs per arm. Median frame CPU time was 91.8–98.1 ms before and 82.3–86.8 ms after, about 11% in this fixture. The software-heavy headless replay misses interactive frame budgets on both arms and is not a production FPS or live turn measurement.
