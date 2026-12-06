# Chat send and reply timing

A user bubble on screen, a durable receipt, a run starting, and the first visible answer are four different milestones. In particular, an accepted message can still be queued behind an active run. A fast projection or network benchmark does not prove that the provider started.

## What failed

- #1652 delivered authorized project history to open clients. #1653 made subsequent windows compact. #1662 painted the project bubble before acceptance, deduplicated the echo, and moved several send preflight reads off the SQLite writer. Those changes did not cover the provider startup read, the project transcript transaction, or assistant text buffering. The inspected Linux desktop and local host both reported 1.19.1 at `ab3e3b97263952c14ffa27fc588bca2b35245cd0`, which includes all three changes. This identifies the local running artifacts, not every paired device, historical route, or model.
- Codex already batches token deltas for 50 ms into cumulative assistant turn-item snapshots. Tot's default filter then drops snapshots without a Markdown paragraph boundary and permits at most one per 400 ms. There was no timer to deliver withheld text after the provider stopped emitting mid-paragraph. Main could receive nothing before the final message.
- Project conversation history additionally indexed durable message rows. The streaming Codex turn item had a stable message ID but no durable message row until completion. It could be available to worker activity or Main without being visible in the project transcript.
- The provider start context and project transcript were read-only queries using a writer transaction. They now use the existing read-only transaction routing while keeping a consistent snapshot. When code really needs to write or is already inside a write transaction, it still uses the writer.

Codex assistant snapshots now pass through the already-batched stream in the default mode. Whole-turn mode and reasoning buffering are unchanged. Project history reads the turn item before the durable message exists, with the same identity and coordination visibility rules. It keeps interrupted partial text and replaces the partial with the final item on the same row. Queue, retry, attachment and authorization behavior are unchanged.

Claude is a different case. Tot requests SDK partial events, but its `stream_event` handler reads thinking deltas, not text deltas. It emits visible text when an assistant block snapshot arrives. The change here does not implement Claude text-delta identity and finalization or make a provider stream if it delivers only final output.

## What the isolated measurements show

| Stage | Observation |
| --- | --- |
| Startup context under SQLite contention | A 600 ms held writer delayed the startup read by 575.0 ms after the existing preflight reads were done. With the reader route, the startup and project transcript reads took 5.4 ms and 7.5 ms while the writer was still held. This is a small SQLite fixture, not a provider-start benchmark. |
| Engine admission and queue wait | The serial-queue integration fixture admitted an ordinary follow-up in 12.9 ms and a notification in 5.8 ms. With a deliberate 300 ms active-run hold, the queued runs started after 335.2 and 322.7 ms from receipt. Promotion after releasing the active run took 15.5 and 11.7 ms. One run per case. |
| Provider process and first output | In five alternating pairs with a fresh offline mock subprocess, spawn-to-Codex initialize was 53.6 ms (51.2–55.4) and turn request to first raw delta was 92.2 ms (91.0–92.5) on the change. The fixture schedules its first delta at 90 ms. These are not authenticated provider, model or preprocessing timings. |
| Raw first delta to an eligible reply | In those same pairs, the old filter first returned output at completion, 510.0 ms (509.4–511.9) after the first raw delta. The new filter returned the first coalesced partial in 50.7 ms (50.5–51.0), and all three partials arrived in order. Terminal text was exact in all ten runs, about 602 ms after the scripted turn request on either arm. This fixture uses the actual Codex stdio decoder, batching helper and policy, not a native window. |

The native Rune fixtures exercise the next boundary separately. Main receives a host invalidation and reads authorized history, throttled by Rune to a 250 ms refresh cadence. A warm project chat receives compact SSE content without another GET for each partial. The host coalesces project change bursts at 150 ms. The compact transport applies every patch before the UI may consume the latest window. The direct projection is still bounded, with an authorized reload on gaps or disconnect. Loopback fixtures do not prove frame pacing on a released build, roaming relay behavior, or first-token latency for a paid provider.

The native fixture sent one 1 MiB attachment per route. Measurements are milliseconds from five runs per condition, shown as median (min–max). The second condition adds 150 ms to fixture HTTP responses only, not to the project SSE socket. These are layout observations from an offscreen debug build, not display presentation or production-network estimates.

| Native stage | Main, loopback | Main, delayed HTTP | Project, loopback | Project, delayed HTTP |
| --- | ---: | ---: | ---: | ---: |
| Pick to upload ready | 70 (60–172) | 216 (203–221) | 78 (67–92) | 212 (207–227) |
| Click to bubble layout | 48 (39–51) | 41 (38–49) | 53 (47–68) | 50 (41–55) |
| Click to observed POST | 64 (54–69) | 55 (51–63) | 95 (77–127) | 69 (55–71) |
| Click to observed acknowledgment | 75 (66–85) | 208 (200–216) | 112 (92–153) | 264 (247–270) |
| Host notification or content to first reply layout | 95 (77–114) | 222 (210–242) | 104 (102–123) | 84 (81–91) |

Every run rendered both partial snapshots and the corrected final reply on one row. After a forced project SSE disconnect, the native client recovered from authorized history without a second send. The first-partial numbers do not include the scripted provider stage above. Under loopback, the second Main partial took 315 ms median to reach layout (298–404), versus 86 ms for project (81–91). That residual cadence is separate from the fixed backend buffering.

## Read-only comparisons

- [Rakazo at `eccd9e1`](https://github.com/elie222/rakazo/tree/eccd9e1bf513c0f92217f5d5134c33d3a172abc1) paints an eligible pending text send before posting, uploads attachments separately, then commits message and run changes transactionally with a stable nonce and queues continuation. Its adapters consume text deltas, batch progress at roughly 250 ms, and flush pending text before an activity line. See `use-composer-actions.ts`, `thread-target.ts` and `run-turn.ts`.
- [Yoji at `7cc2fa0`](https://github.com/firecrawl/yoji/tree/7cc2fa061673cc096100b44b2e7fa7c89a82d4cd) takes Plain Chat from its Convex message subscription after the send mutation creates the user row and working assistant row. It can show working steps, but `PlainChat.tsx` only renders the reply body once the row stops working. That route is not a token-streaming reference.
- [T3 Code at `408f2ec`](https://github.com/pingdotgg/t3code/tree/408f2ec652c3d62954a6a15ad9d81e1a55086e56) uses an optimistic user row and dispatch intent, scoped content events, and a client reducer. Its paragraph filter also batches at Markdown boundaries, but idle-flushes withheld text after 800 ms. Its Claude adapter consumes text deltas. See `useComposerSend.ts`, `assistantStreaming.ts` and `ClaudeAdapterV2.ts`.

No competitor was timed. No messages were sent to a real provider or user conversation.

## Claude and Main follow-up

The recorded Claude SDK sessions deliver root text deltas before an assistant snapshot for the same block. Tot now coalesces those deltas for 50 ms, keeps a stable item ID through the authoritative snapshot, and flushes unfinished text when a turn ends. The default stream passes those cumulative text updates through without the paragraph gate. Whole-turn mode and child text, thinking, tool and approval routing keep their existing behavior. This adapts the block identity and batching approach from [T3 Code's Claude adapter at `408f2ec`](https://github.com/pingdotgg/t3code/blob/408f2ec652c3d62954a6a15ad9d81e1a55086e56/apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts). [Rakazo's turn loop](https://github.com/elie222/rakazo/blob/eccd9e1bf513c0f92217f5d5134c33d3a172abc1/packages/adapters/src/runs/turn/run-turn.ts) also accumulates text, but flushes public progress on a different cadence. Yoji's Plain Chat still is not a partial-text reference.

- In the adapter's deterministic SDK fixture, the first partial arrives at 50 ms instead of the scripted 300 ms snapshot or result. The same item receives corrected terminal text. The interruption case retains a partial that was lost at baseline. These are virtual clock times with a mocked provider, not wall-clock first-token measurements.
- Rune now gates visible Main history separately at 100 ms, with one read in flight. Coordinator and catalog updates still use the 250 ms gate. The transport and authorized read are unchanged. Across five alternating runs of the same offscreen loopback fixture, the second Main partial took 272.8 ms (251.5–286.5) before and 129.1 ms (122.1–154.7) after, measured from host invalidation to row layout. The project stream comparison was 75.7 ms (65.0–85.9) and 70.5 ms (64.9–79.2) with overlapping ranges. Each run checks exact partial and final text on one row.

These checks do not measure display presentation, relay RTT, production load or live provider startup. The startup read fix from #1672 still applies. This follow-up changes no launch, admission or queue policy.
