# Tot connect and thread loading

This investigation compares Tot at `cfb8770dee7f5be9bda4b4629d55561e70d0a937` with the local changes on `feat/connect-thread-performance`. The implementation keeps Tot's backend pin and its separate regular-T3 worker environment.

## Upstream evidence

Theo's attached October 25 screenshot identifies baseline `8f02648`, expanded through the official GitHub API to [`8f026485df097cca71f80218a514f4d2e13bbf43`](https://github.com/pingdotgg/t3code/commit/8f026485df097cca71f80218a514f4d2e13bbf43). It labels the other side only `main`. Its numbers, including 16.0 to 3.6 seconds and 5.4 MB to 490 KB, are T3 measurements. They are not Tot evidence.

The read-only reference checkout is `3d004999362848ae33b6f40e4bbd33b9d5c0ea59`. The official [compare API](https://api.github.com/repos/pingdotgg/t3code/compare/8f026485df097cca71f80218a514f4d2e13bbf43...3d004999362848ae33b6f40e4bbd33b9d5c0ea59) returned 1,471 commits across 15 pages. The local evidence directory retains the complete SHA and subject list in `upstream-range.tsv`. An additional official `main` lookup returned `87d22b00f75a5d45edd219cd68220313c6bb7edd`, committed at 2026-10-25 14:03:11 UTC. That later head is not substituted for the screenshot's unspecified head.

These are the precise upstream changes relevant to the chart's loading mechanisms. PRs and merge SHAs were checked through GitHub, and the implementation was read in the reference checkout. No public benchmark script, exact screenshot head SHA, or screenshot dataset was found in the checked source. The chart's individual gains cannot be causally assigned to one PR or reproduced exactly from the image.

| Upstream change | Mechanism | Tot decision |
| --- | --- | --- |
| [#24589](https://github.com/pingdotgg/t3code/pull/24589), `553203c57b780cef9fb30ad835d759befe0dcb7c` | Enforce bytes and rows inside user turns. SQL bounds the decoded window. Retain interrupt dependencies and targeted-page policy. Stop encoding an unused overflow field. | Backported the server loading changes in patch 0022. Ordinary turns can retain up to 500 rows. Inside a longer turn, pages use 75 rows. |
| [#24648](https://github.com/pingdotgg/t3code/pull/24648), `67c3afbd58e72d088fec7af69d52dd255a00199e` | Opt-in shell omission of idle subagent children, with a separate family read. | Tot's native browser subscribes directly to its conversation, not the upstream all-thread shell. Apply the same principle to Tot's duplicate activity in its own shell. Do not drop worker references or family rows from durable Tot state. |
| [#24723](https://github.com/pingdotgg/t3code/pull/24723), `e57c093cdd9032355c6251dd7192280b915b7a23` | Keep 25 recent settled threads plus exceptions. Page and search older threads. Generation guards reject stale reads. | Tot has no equivalent upstream settled shelf. Copying the filter alone would lose access, counts and exact owners. All Tot assignment summaries stay available. No new shell RPCs or pruning of regular-T3 threads. |
| [#24647](https://github.com/pingdotgg/t3code/pull/24647), `e19fe0837b6eaba1c61a779dac335be281a93ded` | Send repeated message, checkpoint and subagent bodies once. Clients restore omission markers. | Requires both server support and a marker-aware reducer. Tot's manual JSON client cannot safely request it alone. Deferred after the measured paging and existing compact-snapshot wins. |
| [#24643](https://github.com/pingdotgg/t3code/pull/24643), `80455376f01f19c10a06dc08b0629486c017bf79` | Intern repeated IDs in an opt-in response table. The contracts codec expands them. | Tot's client does not run that codec. A flag-only copy would deliver numeric IDs to its reducer. No unsupported opt-in. This is primarily a parsed-size and memory optimization, not equivalent to gzip. |
| [#23751](https://github.com/pingdotgg/t3code/pull/23751), `c7e3993fe9fb8e75ccfb1ac64fb360c130d91689` | Partial stop-request index and grouped counts for all-thread shell SQL. | Not on Tot's native conversation-loading path. No speculative migration or production database writes. |
| [#23987](https://github.com/pingdotgg/t3code/pull/23987), `d7a8d6f32001444e013aa07c8a468ce3e987f9cf` | Read only subagent IDs on shell resume instead of building the whole shell. | Tot's pinned shell resume already uses the project-metadata path without that later subagent census. Its direct conversation resume already uses bounded event replay. |
| [#23783](https://github.com/pingdotgg/t3code/pull/23783), `fd1063ba7c452e2a938484277235afebf0639119` | Keep subagent transcript updates off the shell stream. | Useful precedent for separating shell metadata from transcripts. Tot's own shell now omits duplicate activity bodies for the native client. |
| [#24267](https://github.com/pingdotgg/t3code/pull/24267), `27e0c684c585f955252d65f06206dd11a143bff5` | Omit superseded streaming prefixes within coalescing windows while keeping ordering boundaries. | A live-stream burst optimization. The measured problem here is initial data and reset snapshots. Retain Tot's existing stream behavior. |
| [#24266](https://github.com/pingdotgg/t3code/pull/24266), `17dc1afa15980c72a790271034e3cb13ccf810c6` | Skip unchanged durable shell and config cache writes. | Tot does not use the upstream durable client-runtime shell cache. No cache-port or auth-cache changes. |
| [#20064](https://github.com/pingdotgg/t3code/pull/20064), `b437ec1ab256b108ea0b373cfb35d50f10e0427b` | Avoid a full encode when text already proves an overflow. | Superseded on the selected path by #24589 removing the unused overflow calculation. |

## Changes and boundaries

`web/src/lib/chat/thread.ts` now sends the already-supported `acceptCompactTurnItems: true`. Tot already restored `turnItemsOmitLocalVisible` before exposing snapshots. The server can omit duplicate local items from one array, while the client retains its full projection shape. Unmarked snapshots still work. Completion markers, global cursors, mutation acceptance and reconnect ordering use the existing protocol.

`src/state-feed.ts` clears `threadActivity` only in native shell snapshots and work upserts. The native conversation already obtains these rows through the thread stream. Assignment rows, recent activity, held goals, worker identities, pending input, card anchors and removal IDs remain present. The projection does not mutate stored rows. Legacy responses and full `/api/work/:id` reads retain the original activity.

The implementation now in `backend/` (formerly patch 0022) adapts #24589 to the existing `16918b57d6754d6f145e9b6367c825aa31a740da` pin. It changes `ProjectionStore.ts`, `threadHistoryPaging.ts`, `ThreadStream.ts` and the legacy projection handler in `ws.ts`. It preserves the exported cursor limit and excludes newer workflow-message and todo-list changes absent from this pin. The optional `payloadBudgetExceeded` output is no longer computed. See the [upstream MIT notice](../../vendor/t3/LICENSE).

The backend already negotiated WebSocket compression, and Tot already negotiated gzip for complete HTTP responses. Those are used on both sides. No compression was added to device/browser streaming sockets. No database migration, backend pin change, dependency upgrade or event-storage change is part of this work.

Two implementation shapes were considered locally. A broad client-runtime upgrade would bring ID and body codecs, shell families and settled paging across several ownership boundaries. The selected shape ports the observed long-turn defect and activates the compact protocol already present in Tot. It has fewer compatibility changes and preserves Tot's durable coordinator and regular-T3 execution separation.

The Model the Domain principle kept history cursors and work summaries in their existing structures. Sequence work into verifiable units led to capturing a baseline before the patch, then checking paging before repeated measurements. Delegation, a general review and PR delivery were skipped under the explicit task instructions.

## Measurement contract

The reproducible workload has 300 synthetic backend threads, including 299 settled threads, and one conversation with 902 rows in one user turn. It stores 900 command outputs of 8,192 bytes each, a user message and an assistant message. The existing wire projection strips tool-detail bodies before delivery. The Tot shell contains 150 accepted assignments with 40 synthetic activity entries each. Values are deterministic. No personal database or provider credential is part of the fixture. Final child processes use isolated home and XDG directories.

The benchmark runs the actual source backend with its migrations in temporary databases. It seeds only those fixture databases. It runs the real Tot HTTP service for `/api/state?native=1`, the real `NativeWebClient` cookie and WebSocket proxy, and Tot's actual `ChatRpc` and `ChatThreadStore`. Browser cookies are minted through the backend's supported pairing and browser-session endpoints. WebSocket `permessage-deflate` negotiation is asserted. The source backend runs directly under Node with the same frozen dependency tree on both sides. No build, install or provider turn occurs.

The shell service and native proxy have separate loopback listeners in this experiment. The proxy uses a fixture binding to the real authorized cookie. Thus these are observed transport-and-client-state timings through the production loading code, not a full installed-app startup or a browser rendering measurement. The request reaches the real server and the client consumes the result. Pairing, backend boot, provider discovery, the bootstrap UI, React layout/paint, TLS and Tailscale relaying are outside the timed region.

Each cold measurement starts before the shell HTTP request and ends when the conversation store receives `synchronized` after its snapshot. A reconnect measurement performs another full native shell read and resumes from a cursor with more than 128 retained events, forcing the real server's bounded reset path. Quiet replay is measured separately with the final retained message and turn-item events. It uses the real preceding conversation projection with those final rows removed, and the focused client regression also checks preservation of an existing projection on reconnect. These are different cases. Quiet replay is not described as a demonstrated speedup.

Uncompressed JSON is counted from received HTTP bodies and decoded WebSocket messages. HTTP encoded bytes are the actual received gzip body. WebSocket wire bytes are counted on the underlying socket after upgrade, before inflation, including WebSocket framing. HTTP headers, TCP/IP overhead, handshake bytes, requests and ACKs are excluded from the byte table. They still consume time and link capacity. Parse probes run after synchronization, outside the latency region. The store's receive/restore work is timed separately. Parse and receive probes are not a browser CPU profile.

Every non-success response, incorrect cursor, missing newest item, missing history row or duplicate history row fails the benchmark. The two sides must preserve the exact newest item body. On the patched side the benchmark walks all older pages and checks all 902 unique rows, in addition to timing the first page. Older-page validation is outside the cold and reconnect measurement. The 299 settled thread rows are not removed from storage.

Loopback uses five alternating runs per side. Shaped runs use three alternating runs per side, matching the requested median-of-three comparison. Each HTTP request opens a new TCP connection. A thread subscription uses its own new WebSocket connection with the real ticket, upgrade, RPC and ACK protocol.

The host rejected `unshare --net` with `Operation not permitted`. No host network settings were changed. The shaped run uses a transparent real TCP forwarder with 1,250-byte chunks, 50,000 bytes/s in each direction and 200 ms one-way delay. This is 400 kbps and 400 ms application RTT, measured by elapsed completion time over real sockets. It is not kernel packet shaping and does not delay SYN/ACK, emulate packet loss, or force a new TCP connection for each RPC inside a WebSocket. It therefore differs from Theo's stated setup. An initial shaper run failed with HTTP 403 because the shaper port appeared in `Host`; preserving the actual service host fixed that routing error. A later attempt rejected a changed cursor. Automatic settlement was disabled for the fixture. Another attempt exposed compaction of its synthetic metadata backlog, which no longer forced a reset. The final fixture seeds a consistent event log, projection metadata and turn positions, retains noncompactable turn-item events, and asserts the server actually emits a snapshot for the reset case. It also asserts exactly two events for quiet replay. Failed attempts are excluded, rather than counted as fast loads.

The host had 24 available cores. Load average was about 1 to 2 during the runs. Other authorized writers remained running and were not stopped. A separate CPU-profile run was excluded from reported latency. Profiles show most sampled time idle, shell serialization in `server.ts` and projection work in `state-feed.ts`, and paging/projection work in the backend. Startup dominates whole-process profiles, so they do not establish a per-request CPU ceiling. The shaped limiter is the serialized response on the constrained downstream link. The larger unchanged shell summaries and the fixed ticket/upgrade/RPC round trips remain after these changes.

## Results

The accompanying [results JSON](connect-thread-performance-results.json) contains the measured runs, medians and ranges. Local raw runs, staging identities and separate CPU profiles remain under `out/connect-thread-performance/`. The result file contains synthetic metrics only. Earlier probe runs under `out/connect-performance*` are not the final comparison.

Faster for cold loading, full shell reload with reset, and standalone large-thread loading on this fixture. Quiet replay and client receive/restore work show no meaningful improvement. Values below are median [minimum, maximum].

| Observed path | Before | After |
| --- | ---: | ---: |
| Cold shell plus thread, shaped seconds | 38.422 [38.378, 38.461] | 8.977 [8.973, 8.989] |
| Full shell reload plus reset, shaped seconds | 38.379 [38.363, 38.396] | 8.971 [8.969, 8.975] |
| Standalone thread load, shaped seconds | 2.401 [2.369, 2.427] | 1.751 [1.749, 1.766] |
| Quiet replay, shaped seconds | 1.690 [1.688, 1.693] | 1.687 [1.683, 1.687] |
| Cold shell plus thread, loopback ms | 223.719 [201.703, 343.264] | 43.194 [37.707, 66.797] |
| Full shell reload plus reset, loopback ms | 224.123 [203.135, 259.769] | 45.759 [41.226, 51.198] |
| Standalone thread load, loopback ms | 90.637 [87.813, 194.010] | 17.860 [15.955, 39.119] |
| Quiet replay, loopback ms | 11.731 [9.386, 18.295] | 10.908 [8.044, 15.322] |
| Shell JSON parse probe, loopback ms | 8.154 [5.775, 11.108] | 1.630 [1.550, 2.239] |
| Thread JSON parse probe, loopback ms | 1.939 [1.828, 2.178] | 0.116 [0.100, 0.141] |
| Thread receive and restore, loopback ms | 0.030 [0.023, 0.145] | 0.046 [0.026, 0.174] |

The byte counts below come from received responses in the shaped run. Counts are identical across its three runs for each side.

| Received data | Before bytes | After bytes |
| --- | ---: | ---: |
| Tot native shell JSON | 5,152,010 | 964,059 |
| Tot native shell gzip body | 1,774,060 | 339,134 |
| Thread stream JSON | 848,932 | 41,698 |
| Thread stream compressed WebSocket frames | 30,211 | 3,003 |

Total observed cold response JSON falls from 6,000,942 to 1,005,757 bytes. The first thread snapshot contains 902 rows before and 75 after. The after run loads its first older page of 75 rows in median 473.6 ms under shaping, with a range of 472.6 to 477.7 ms. It subsequently recovers all 902 rows in order. Paging delays that work until requested.

At 50,000 bytes/s, the baseline shell body alone requires at least 35.48 seconds of serialization. Its observed transfer median is 36.00 seconds. The after shell requires at least 6.78 seconds and transfers in median 7.22 seconds. This arithmetic checks the configured limiter; the latency table uses actual elapsed times, not these byte-derived lower bounds. The remaining approximately 1.7-second thread handshake and RPC cost explains why a tenfold reduction in thread wire bytes does not produce a tenfold thread-load speedup.

Both final runs report zero errors. The receive/restore ranges overlap, and the loopback quiet-replay ranges overlap. The few milliseconds separating shaped quiet replays are too small to claim a useful latency gain from this workload. No measured heap, battery, browser-rendering or production-user speedup is claimed.

## Rerun

Current preparation copies the owned `backend/` tree for the after side. Set `BENCH_BACKEND_BASELINE` to an explicit pre-optimization backend source tree for the before side; the retired vendor archive and patch sequence are no longer build inputs. Existing results JSON retains historical path/digest labels as measurement evidence.

Use Node 24 and the existing Tot dependencies. This worktree temporarily linked `node_modules` to the normal Tot checkout's existing dependencies. If dependencies are absent here, recreate that read-only dependency link before rerunning, or run from a checkout that already has them. Set `BENCH_DEPS_SOURCE` to an already prepared backend source directory with installed frozen dependencies and the same `pnpm-lock.yaml` as `backend/`. This task reused the existing `16918b57d6754d6f145e9b6367c825aa31a740da-51472085f4dd27c8` source under the normal Tot checkout's `out/tot-chat-source/`, read-only. No dependency installation is performed by these commands.

> Historical web-client benchmark. Use the pre-retirement source revision `57fc52792` to rerun these commands; this benchmark does not measure native Tot.

From this checkout, use a fresh output directory if the backend patches changed.

```sh
export BENCH_DIR=out/connect-thread-performance-rerun
export BENCH_DEPS_SOURCE=/absolute/path/to/existing/pinned/backend-source
node scripts/prepare-connect-benchmark.ts
BENCH_RUNS=5 node scripts/benchmark-connect.ts
BENCH_SHAPED=1 BENCH_RUNS=3 node scripts/benchmark-connect.ts
BENCH_PROFILE=1 BENCH_RUNS=1 node scripts/benchmark-connect.ts
node scripts/summarize-connect-benchmark.ts > out/connect-thread-performance-rerun/results.json
```

The preparation command verifies the source checksum and applies every selected patch with zero fuzz. It reuses dependency symlinks after checking the lock hash. Source identities prevent accidental reuse of a stale stage. The benchmark captures changed baseline modules from the fixed base commit and shares unchanged modules with this checkout. It runs temporary listeners, stops its own processes and removes its own temporary fixture databases. It never installs or restarts the user's Tot service.

These are the focused regression commands.

```sh
node --test test/chat-history-budget.test.ts test/chat-direct-thread.test.ts
node --test --test-name-pattern='native shell|large JSON' test/refresh-startup.test.ts
node --test --test-name-pattern='native browser transport requires' test/native-t3-integration.test.ts
```

All 15 focused regressions pass. They cover budgets inside user turns, ordinary turns, oversized rows, interrupt dependencies, inherited identity, complete ordered paging, compact restore, stale cursors, duplicate events, replay, lost mutation acknowledgements, held work, pending input, gzip, cookie authorization and device revocation. No full suite, build, lint, typecheck, general review, visual browser check or physical-device run was performed.

Remaining limits include oversized single rows and large unpaged control records. One oversized row must still be admitted to keep paging moving. Upstream's control-record pruning is also outside this patch. Real-user latency, browser paint, device CPU and memory, active provider streaming, inherited SQL fork traversal and external regular-T3 connection performance remain unmeasured. Local source preparation does not establish installation or release acceptance. Tot owns delivery and activation after handoff.
