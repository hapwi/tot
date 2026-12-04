# Task history reads and durable work invariants

A cold Tasks read looked up saved timers once per task. Each lookup read and parsed all timer rows, including finished timers and timers for unrelated tasks. The same single-task lookup backs a read of the `tot_wake` tool. The change reads matching rows in SQLite and groups the results for Tasks in one pass. It changes no schema, timer scheduling, dispatch, or authorization.

## Reproduce

From the candidate checkout, run:

```sh
mkdir -p out/task-history/base
git archive 0ef55d1b4ec8df1868db772216baaea032f02459 src backend/packages/shared/src package.json web/src |
  tar -x -C out/task-history/base
node scripts/benchmark-task-history.ts out/task-history/base .
node --test test/work-summary.test.ts test/autonomous-coordination.test.ts test/durable-work-invariants.test.ts
```

The script uses the actual SQLite-backed `workSummary` called by `GET /api/tasks`, before HTTP pagination, and the actual `taskWakes` reader used by the tool. It gives both versions the same generated database and runtime. The history has one worker per task, one live worker per eight tasks, and either no timers or two finished and one waiting timer per task. It reopens each store before timing a cold projection. Each single-task sample averages 20 reads against an already-open store. Each side gets two warm-up rounds and seven measured samples, with the sides alternating. After every sample the script checks task and wake counts and compares a hash of the entire output. The script emits every sample. No client paint, transport, provider calls, database-open time, or warm Tasks cache hit is included.

A separate CPU profile of the baseline attributed 48,007 of 52,228 samples to `taskWakes` and its callees. Row retrieval and JSON decoding dominated. At 1,200 tasks and 3,600 saved timers, the old projection could pull 4.32 million rows into JavaScript. The new projection pulls 1,200 matching active rows in one query. SQLite still scans this key range. It does not need an index migration. The code does not assume deployed histories have this same distribution.

Node v26.14.0 on Linux, 24 logical cores. Background work continued. Values are median [minimum, maximum].

| Tasks / timer rows | Tasks before (ms) | Tasks after (ms) | Single task before (ms) | Single task after (ms) |
| --- | ---: | ---: | ---: | ---: |
| 40 / 120 | 16.251 [15.235, 18.852] | 10.288 [8.031, 11.919] | 0.175 [0.149, 0.208] | 0.099 [0.087, 0.121] |
| 400 / 0 | 97.398 [81.402, 100.389] | 84.290 [72.328, 89.746] | 0.013 [0.011, 0.019] | 0.032 [0.027, 0.034] |
| 400 / 1,200 | 717.251 [684.756, 769.691] | 77.712 [75.556, 84.137] | 1.460 [1.379, 2.093] | 0.546 [0.527, 0.579] |
| 1,200 / 3,600 | 6364.680 [5237.820, 7538.153] | 306.353 [248.989, 552.997] | 4.687 [4.012, 6.759] | 1.514 [1.404, 2.210] |

All 56 measured outputs matched their fixture reference with zero errors. The 1,200-task fixture with timers improved by about 21× for Tasks and 3× for one wake lookup. The no-timer Tasks ranges overlap. The no-timer single lookup added about 19 µs. A Tasks refresh with the existing summary cache was not measured.

The paired comparison is preserved in [the raw samples](task-history-results.json).

## Invariants and boundaries

**Wake projection preserves exact work membership and ordering.** Each non-control work row enters one summary group under its stored canonical owner. A wake belongs to the group containing its exact work ID, never a matching title or thread. The batched query selects the union of the former per-group IDs and excludes the same two terminal phases. Taking one group's subsequence after the stable time sort is equivalent to sorting that group's filtered input. The key order breaks equal-time ties as it did in the baseline settings index scan. No extra cached value spans a write or rollback.

**Stop is monotone in event order, not delivery order.** Assume one serialized read/write per observation, valid saved timestamps, and a caller that has already classified genuine user input. Order events by the pair (parsed time, stop bit), with stop greater than resume at the same time. The first valid event stores its pair. For every later event the reducer keeps the old value if the incoming time is lower or is equal with its stop bit false. In the remaining case the incoming pair is greater, or equal and leaves the Boolean unchanged. By induction, the paused bit is the bit of the maximum observed pair, independent of arrival order and duplicate observations. The test explores all 24 permutations of four observations with stale and tied times and checks every prefix and another session. This proof covers the reducer, not provenance classification or simultaneous processes racing a read and write.

**A scheduled wake never changes the accepted run it names.** The test explores both serialized pump orders and every placement of a later run and a stop, deferred hold, or check. It checks every prefix of 72 schedules against the actual persisted inbox. A due wake creates exactly one row while eligible. A gate or replacement before the first pump prevents that row. A later stop does not erase an already prepared row. The downstream consumer must still recheck delivery gates. The test covers two real SQLite handles called in a serial order, not two processes executing the same pump concurrently and not exactly-once provider delivery.

**Control authority and report recovery are separate.** The control scope check explores an eight-case matrix over turn kind, session, and epoch. A matching control turn only sees its explicit deduplicated task IDs. A scope result grants no send or merge permission. The recovery test checks every prefix of 24 arrival orders. An identical reply in another session, or a streaming reply in the right session, cannot acknowledge a prepared result. Repeated reconciliation and a fresh reader preserve the matching final message ID. These are bounded checks of the current low-level functions. They do not prove every caller or approval boundary.

**Observed counterexample.** A second, already-warmed `Store` can miss report recovery even after an independent writer saves a matching final reply. Warm the observer's reconciler, then use another handle to write a prepared report and its matching assistant message. The observer reads the new database rows directly but its own revision has not changed, so reconciliation still skips the report. A fresh handle acknowledges it. The counterexample test records both outcomes. The normal server passes one `Store` through its collaborators. The desktop update path stops the host before opening that database. This PR does not introduce cross-process invalidation or claim recovery with concurrent independent writers.

## Scope decisions

The T3 reference has no matching Tot Tasks projection or task-wake table. Existing run IDs, stop gates, legacy queue outcomes, and native iPhone `chatRuns` are retained. Removing those compatibility branches or replacing the scheduler would exceed the evidence. No installed host or production data was used.
