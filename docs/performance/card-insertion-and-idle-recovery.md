# Worker-card parsing and idle recovery

The baseline is Tot `ce0b20cd0c6ae50ef0c66f57e303c8fa922fe31b`. This investigation uses the bound project checkout. It does not restart, activate or change installed clients, hosts, providers or production data.

## Reproduction and cause

> Historical web-client benchmark. Use the pre-retirement source revision `57fc52792` to rerun these commands; this benchmark does not measure native Tot.

`node scripts/benchmark-card-summary.ts` runs the actual `workerUpdate` parser from the baseline and current source. It alternates five runs per side and compares every returned field, including the complete result body. Fixtures are synthetic. Each card has either ordinary Markdown, a short first paragraph with 50,000 unmatched brackets in its details, or 50,000 unmatched brackets as its first paragraph.

The baseline `plainSummary` eagerly transforms every paragraph before selecting the first nonempty paragraph. Its Markdown-link regular expression retries each unmatched opening bracket against the remaining text. That creates quadratic synchronous work. A separate CPU-profile run with `node --cpu-prof --cpu-prof-dir=out/card-summary scripts/benchmark-card-summary.ts` attributed 19,328 samples to that regular expression. The next busiest reported function had 16 samples. The profile is diagnostic only; its timings are excluded below.

The change selects paragraphs lazily and uses a forward scanner for link labels and destinations. Full card details, links and handoff text remain available. It also protects malformed content in the first paragraph rather than only avoiding later paragraphs.

## Measurements

[Raw unprofiled samples](card-summary-results.json) retain all runs. Units are milliseconds, median [minimum, maximum]. Node was v26.13.0. The host had 24 logical cores and load averages 3.26/2.80/2.69. Other workloads continued. Both sides ran on the same host and runtime, alternating, without CPU profiling.

| Actual parser fixture | Baseline | Changed |
| --- | ---: | ---: |
| Ordinary short result | 0.019 [0.010, 0.109] | 0.013 [0.010, 0.192] |
| Short summary plus malformed details | 1661.639 [1596.199, 1688.764] | 0.158 [0.126, 0.167] |
| Malformed first paragraph | 1634.662 [1486.444, 1763.161] | 0.419 [0.265, 0.865] |

All 30 measured outputs matched, with zero errors. The ordinary result has no measurable improvement above noise. The malformed fixtures remove over 1.6 seconds of synchronous parser work. The limiter in the baseline is regular-expression CPU work on one thread. These are parser measurements, not end-to-end UI timings. React rendering, layout, network latency and provider response time are excluded. This demonstrates a possible card-insertion stall, not proof that a user's particular card contained this input.

## Transport and T3 Code comparison

The read-only T3 Code reference is `f6503f0e717f5d577a897149b4ceeb3d1bf00b3a`.

- T3 `packages/client-runtime/src/rpc/protocol.ts` specifies a 15-second ping timeout. `rpc/session.ts` disables automatic transient RPC retries and lets the connection supervisor handle reconnection. Tot's browser RPC previously checked a silent OPEN socket only when returning to the foreground. An already visible idle conversation could remain falsely live indefinitely.
- Tot now starts an Effect-compatible Ping five seconds after connection or the preceding successful probe. It waits up to 15 seconds for any parsed frame. Silence resets that transport. Existing thread recovery then resubscribes from its last accepted sequence with its existing backoff. It never resends a pending mutation. Foreground checks share an existing probe. Stop, reset and close retire timers and ignore stale sockets.
- Deterministic fake-clock regressions exercise a synchronized connection that stays OPEN without responding. It closes after the five-second initial delay plus the 15-second probe deadline. At the 500 ms reconnect backoff, the replacement subscribes after cursor 42. The projection survives. A pending mutation becomes acceptance-unknown and is not resent. A valid command response satisfies liveness and resolves once on the original socket. These times describe timer policy, not measured real-network recovery latency.
- Tot's backend `backend/apps/server/src/ws.ts` already bounds initial snapshots and replay and calls `coalesceThreadLiveStream` on live events. Its owned source is unchanged. Card parsing happens in the client after delivery. No evidence here supports changing provider retry behavior, dropping stream events or upgrading the backend.
- T3's `apps/web/src/components/chat/MessagesTimeline.tsx` and Tot's `web/src/components/chat/timeline.tsx` already use memoized rows and LegendList virtualization. Virtualization cannot prevent a mounted row's synchronous summary parser from blocking the browser. No timeline or follow-up-send files changed.
- Connected desktop loads the host's web frontend. Web and mobile PWA share the affected parser and RPC. Native iOS uses a separate Swift frontend. `apps/native/Shared/Connection/BackendClient.swift` bounds its SSE request at 65 seconds against a 25-second host heartbeat; `Shared/Store/TotStore.swift` owns its reconnect task. No native Swift change or physical-device verification is claimed.

## Validation and limits

Focused source regressions cover formatting, malformed Markdown, complete card details, idle liveness, normal socket retention, replay cursors, uncertain sends, late acknowledgements, history and draft retention. Required PR checks are recorded by GitHub. There is no separate general review or full-suite run.

The installed desktop, physical mobile/PWA sleep, real card click-to-paint, genuine provider outages, authentication expiry and network partition timing remain unverified. The fixtures establish two independent failure mechanisms; they do not establish that transport caused the reported card freeze. No browser render trace was captured because this checkout has no frontend dependencies installed and this task does not install or activate a client.

The worker can see shell exits but its tool catalog has no native command item IDs or `tot_proof`. Tot must reconcile native evidence separately before final acceptance. Progress reports request file-ownership coordination; this patch stays outside the other worker's follow-up-send and thread-view paths.

Model the Domain kept socket ownership in ChatRpc and cursor ownership in ChatThreadStore. Sequence Work into Verifiable Units kept the parser regression green before adding the transport change. Hapstack delegation steps ran locally under repository policy.
