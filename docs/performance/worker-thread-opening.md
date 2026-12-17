# Worker thread opening

## Current behavior and reference

At base `c4014dd597185ca6a15c0a02d6aefed657267f58`, an uncached Tot worker waits for `ChatRpc.open()` to POST a WebSocket ticket, upgrade `/ws`, then request `orchestration.subscribeThread`. `DirectTimeline` displays “Loading thread history…” until a projection arrives. Running and finished workers share this path. See `web/src/lib/chat/rpc.ts`, `thread.ts`, and `components/chat/timeline.tsx`.

Earlier fixes already provide hover warming, six retained sessions, IndexedDB display snapshots, compact bounded socket snapshots, and cursor replay. See `native-thread-sessions.ts`, `native-thread-snapshots.ts`, and the earlier `connect-thread-performance.md`. They help revisits and hovered cards; they do not remove the serial cold handshake. The October 20 agent-thread fix (`32edde25`) predates the current native viewer.

The read-only T3 Tot Checker reference uses retained/persisted projections, a shared environment session, and a bounded HTTP snapshot before cursor subscription. See its `packages/client-runtime/src/state/threads.ts` (`makeEnvironmentThreadState`, `subscribeDynamic`) and `boundedThreadSnapshotHttp.ts`. Its approach explains how it can display history before a new per-view WebSocket handshake; no live Checker UI latency was measured here.

At the time of these measurements, the retired desktop shell used the host web app. Those measurements do not describe the current native Rune client.

## Change

Worker sessions now request the existing bounded compact HTTP snapshot alongside the existing socket subscription. HTTP can supply the first projection without waiting for ticket/upgrade/RPC. It remains synchronizing and cannot dispatch until the socket completion marker. The socket owns the authoritative snapshot and live updates; HTTP never overwrites an existing projection or a stopped/replaced viewer. Compact restoration and older-history cursors use the existing reducer. HTTP failure falls back to the socket. Main conversation and external worker transports are unchanged.

This deliberately pays for a second bounded snapshot on cold opens instead of delaying subscription on a slow HTTP request or sharing transports whose resets could interrupt the main conversation. No new server endpoints, grants or data writes were added.

## Measurement

> Historical web-client benchmark. Use the pre-retirement source revision `57fc52792` to rerun these commands; this benchmark does not measure native Tot.

Run `node scripts/benchmark-worker-opening.ts`. This uses real loopback HTTP/WebSocket traffic through Tot's actual `NativeWebClient` proxy with a synthetic browser binding and synthetic running/completed projections. It alternates old and new paths five times each. It checks projection run status, live synchronization, denied unauthenticated HTTP, live metadata updates, and exact request counts (five bounded HTTP, ten tickets, ten upgrades, ten subscriptions per case). All 40 opens succeeded. No live threads or user data were read or changed.

The connected-desktop **transport fixture** injects 80 ms per HTTP response, WebSocket upgrade and stream response to model round-trip waiting. This is not a connected physical desktop or UI-paint measurement. The serial three-phase wait is the measured limiter. Five runs per side, milliseconds, median [minimum, maximum]:

| Fixture | Before first projection | After first projection |
| --- | ---: | ---: |
| Host, running | 6.67 [5.57, 18.39] | 3.50 [3.01, 5.62] |
| Host, completed | 5.44 [5.33, 5.98] | 3.06 [2.01, 3.36] |
| Connected transport, running | 243.47 [242.99, 244.61] | 82.45 [81.54, 83.12] |
| Connected transport, completed | 243.93 [243.76, 245.95] | 83.24 [83.15, 83.75] |

Transport-fixture initial display is faster under delay, consistent with removing two serial waits before display. Host measurements are noisy and do not establish a useful user-visible speedup. Live readiness still takes about 244–246 ms under delay: this change improves initial display, not handshake completion. The host had 24 cores, load average 3.31/2.82/2.14; other workloads were not stopped. Raw samples and live-readiness timings are retained in [results JSON](worker-thread-opening-results.json); reruns generate ignored `out/worker-opening/results.json`.

Focused regressions cover initial HTTP synchronization/write gating, cursor preservation, late responses after snapshot/deletion/stop, wrong-thread responses, same-origin protocol/credentials, existing replay/paging/compact restore, cache boundaries and device revocation. No build or full suite was run.

## Remaining acceptance limits

Actual installed-host SQL latency, long real transcripts, physical connected desktop click-to-paint, and live Checker UI timings remain unmeasured. This fixture exercises the production client transport and host proxy but substitutes backend data/authorization. The installed desktop was not activated or restarted. Native command item IDs and `tot_proof` are unavailable in this worker's tool catalog; shell exits are available, but native evidence verification must be reconciled by Tot before acceptance.
