# Main chat admission and startup

## What the 1.20.0 trace establishes

The saved Main inputs and matching backend projections have these intervals. The backend run and the provider turn have separate start markers.

| Boundary | First input | Follow-up |
| --- | ---: | ---: |
| Host saved input to dispatching receipt | 74 ms | 36 ms |
| Host saved input to backend admission | 5.264 s | 12.434 s |
| Backend admission to backend run start | 31.429 s | 23.921 s |
| Backend run start to provider turn start | 1.215 s | 1.449 s |
| Provider turn start to first assistant row | 3.955 s | 1.674 s |
| Final provider output to final backend row, from the original trace | 59 ms | 46 ms |

The follow-up targeted the first run at host intake, but its saved native input was `queued_turn` on a new run. Admission occurred 674 ms before the first provider turn registered as started. The observed state does not record why the steering readiness wait ended. It does rule out successful delivery into that provider turn. Both runs used the same provider instance, selection and provider thread. Both startup effects succeeded on their first recorded attempt.

The follow-up waited 6.262 s for the prior run to finish, 10.381 s from that run ending to its own startup effect being enqueued, then 7.278 s to the backend run start. The first interval is expected serialization once the message is queued. The two other intervals are separate from model output generation. They are not entirely explained by the projection fix in this change or the startup SQL fix in [#1689](https://github.com/hapwi/tot/pull/1689).

The 11.843 s event-loop stall remains in the stall log, but the matching detailed spans rotated out. The stall sample contains 6.108 s user CPU, 4.793 s system CPU and 139 major faults. These are totals over the sample window, not an attribution to a particular operation. No frame or navigation trace survived for the reported interaction. Backend row timestamps cannot establish a screen reload or show when text was painted.

## Reproduction and fix

Ordinary queue promotion used the full command projection, including old user inputs that could not affect the next turn. In a provider-disabled SQLite fixture with 6,000 synthetic historical user inputs, the original path deserialized all 6,000 before advancing the correct input. The bounded path uses Tot's existing command window for the active queue and recent controls. Provider switches, handoff history and legacy queue bindings that need the wider projection still take that path. The queue order, thread lock, stop and pending-decision policy did not change.

In five alternating fixture pairs after one warm-up pair, median promotion time was 134.6 ms unbounded (117.1–165.3 ms) and 9.1 ms bounded (8.2–10.9 ms). The paired test restores the old read inside the same fixture. Each run must advance the same first queued input, keep the second queued, and count the exact history rows hydrated. The unbounded runs hydrated 6,000 old inputs and the bounded runs hydrated none. These are in-memory fixture timings under shared host load. They do not estimate the change in installed-host latency.

```sh
cd backend
TOT_QUEUE_PROMOTION_TIMING=compare vp test run apps/server/src/orchestration-v2/Orchestrator.control-reads.test.ts -t 'promotes queued input'
```

The local T3 reference also uses a recent command projection for promotion. Its automatic steering policy queues in the gap before the provider turn is running. Tot additionally waits for a bounded readiness signal without holding the thread mutation lock. Stubbed provider fixtures verify steering when readiness wins, fallback on timeout or completion, and preservation of Stop. Separate contention fixtures hold the SQLite writer, the workspace lease and earlier outbox effects. They distinguish reads that can proceed, same-thread effects that must wait, and work on independent threads that can run together.

A path-level probe with two ordered host intakes made the distinction visible. A 2.2 s asynchronous predecessor hold left a 50 ms heartbeat on time. A 2.2 s synchronous CPU block delayed that heartbeat to 2.201 s and produced a 2.208 s histogram gap. Both cases kept the input order. The artificial block validates the distinction between waiting and a stalled loop, not the cause of the historical stall.

## Boundary measurements

`TOT_HARNESS_PERFORMANCE=1` adds `intake_to_dispatch` to the host's existing timing output. It is measured from saved user input, not from the client's click. `dispatch_acceptance` measures the separate RPC completion. Backend spans label the steering readiness wait, queue promotion, effect claim delay, context read, session open, native thread load, and submission. The preparation spans do not measure provider output generation. The submission span may include context delivery and adapter acknowledgement. Match the persisted provider-turn and assistant-row timestamps to measure generation and ingestion separately.

The Rune loopback fixture can write partial and final Main frames by setting `TOT_NATIVE_FIXTURE_PAINT_DIR` to an existing scratch directory. In one debug run with a 150 ms synthetic send-response hold, the user bubble laid out at 27.5 ms and the receipt was seen at 195.4 ms after send. The second partial and final text were readable in the offscreen frames at 219.2 and 203.3 ms after their respective fixture events. The first offscreen raster was dim during the entrance animation. It is not a first-readable timing. These samples include test pumping and GPU readback. They do not measure compositor presentation, a relay, or the installed client's paint time.
