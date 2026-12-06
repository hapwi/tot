# Readable messages on the first worker visit

Tot Stable 1.20.0 points to `550e9532e`. The implementation baseline was verified against remote main at `6fa1fcb0e`. Its worker history path matched Stable. The branch was then integrated against verified main at `ceb1ee334`, which also contains the [Load earlier anchor fix](https://github.com/hapwi/tot/pull/1687) and [scoped streaming fix](https://github.com/hapwi/tot/pull/1689). This comparison is of source and synthetic fixtures, not installed apps.

| Change | What it already did | What still happened at first open |
| --- | --- | --- |
| [#1589](https://github.com/hapwi/tot/pull/1589) | Sought the indexed worker tail and supplied an earlier excerpt if the first page was all activity. | Up to 50 mixed items still competed with the text for the first page. |
| [#1646](https://github.com/hapwi/tot/pull/1646) | Let a cold native chat land sooner and bounded some Main and project layouts. | It did not change which worker items the host read. |
| [#1671](https://github.com/hapwi/tot/pull/1671) | Reused a matching in-flight project chat read. | Two obsolete blocking calls could still occupy both foreground history slots in Rune. |
| [#1677](https://github.com/hapwi/tot/pull/1677) and [#1679](https://github.com/hapwi/tot/pull/1679) | Cut hidden projection work, added a partial transcript index, and made generic older history seek from the cursor. | The worker's mixed recent page still traversed activity and loaded its command bodies before discarding or summarizing them. |

The read-only T3 reference at `412e22335c` uses an environment-and-thread key for persisted snapshots. `packages/client-runtime/src/state/threads.ts` restores the saved sequence and attempts replay. It rejects cached snapshots that would omit a pending question. `apps/web/src/connection/storage.ts` validates the stored identity and drops invalid or oversized snapshots. `apps/server/src/ws.ts` negotiates a bounded first snapshot and optional deferred work, and replaces unsafe replay cursors with a snapshot. These are comparisons of mechanisms, not a claim about T3 timing or what its cache authorization permits in Tot.

## What the worker reads now

Rune asks for the latest eight authorized messages. **Load earlier** keeps a separate message cursor. **Activity** opens the existing safe work projection and pages it separately. The host decodes command bodies only when it needs those summaries. It does not expose raw output or private reasoning in the activity panel. Forks and exceptional visibility can still require a canonical metadata scan. Unread lookback can still run for a known receipt, but a fresh worker page can render before that lookup finishes. Older hosts ignore the optional message-only query and retain their existing mix of messages and safe activity.

Rune keeps two physical foreground slots and one queued request. A newer selection cancels obsolete thread HTTP futures and ignores obsolete results. A server that already started a projection may still finish it. Rune starts the owned worker's live subscription after the first window lands. The existing scoped snapshot, delta, reset, and authorization checks still apply. An activity page is discarded when the selected thread or its access changes. External worker references and other clients keep their existing read contracts.

The persistent snapshot option was left out. It cannot help a never-opened worker and would need a paired-device and exact environment/thread scope, a current authorization decision before display, and explicit deletion on revocation or history invalidation. The existing in-memory revisit cache does not gain any new scope or lifetime.

## Measure the text, not the response

The loopback test starts a fresh Rune process for each sample. It clicks a worker in the Team list and waits for the expected text to produce a visible, opaque element inside a 1,100 × 734 pt native viewport. It also selects a fresh worker after two delayed reads. The same fixture, HTTP encoding, and debug build profile apply to both revisions. The test reports SQLite index rows admitted by the page query, candidate rows counted, payloads materialized, and decoded run, request, and transfer counts. A count can still visit a covering index. These tests do not measure GPU scanout, a real paired host, or provider startup.

Five alternating pairs used 18,000 items, including 1,800 trailing non-message rows and 4 KiB of output per command. The obsolete reads were held for 450 ms. Times are medians in milliseconds with observed ranges in parentheses.

| Stage | Stable-equivalent path | Messages first |
| --- | ---: | ---: |
| First click to visible text | 138.23 (101.74–146.90) | 117.36 (108.83–165.66) |
| Rapid-switch final click to visible text | 429.26 (412.01–445.18) | 82.19 (68.78–92.56) |
| SQLite page | 19.18 (16.79–26.07) | 5.62 (4.31–6.87) |
| Loopback HTTP | 28.01 (25.61–53.33) | 13.19 (11.72–17.18) |

Isolated click ranges overlap. The rapid-switch ranges do not. The loopback observed nine obsolete connections close early across the five candidate runs, against zero for the baseline. All ten runs returned readable text with zero HTTP errors. The initial page query delivered 1,900 index rows to the old scan and nine to the new scan. It materialized 51 versus eight payloads and encoded 23,422 versus 4,495 bytes. Both read one run and no request or transfer records. The old queue waited on an obsolete connection. The candidate's remaining time is largely outside the measured server handler and includes offscreen layout and frame scheduling.

In a no-hold control with 3,000 items and a 90-item tail, five alternating pairs produced overlapping ranges. First click was 99.52 ms (93.00–130.28) versus 107.42 ms (105.11–120.04). The last rapid click was 66.48 ms (61.75–68.67) versus 73.87 ms (65.55–85.03). All ten control runs returned visible text and zero HTTP errors.

One separate baseline run with 401 run records returned HTTP 200 in 89.37 ms, including 21.65 ms to load run metadata, but did not display text within the five-second fixture limit. That run is not a latency sample. Five candidate runs with that workload all displayed text, at 131.19 ms median (128.66–149.10). Those runs are not a paired speedup. The compact worker view still decodes run records for the existing exact thread status and counts, so these measurements do not establish a latency ceiling for a thread with many runs.

Run the ignored Rune fixture with the corresponding baseline and candidate test binaries, both built in the same Cargo profile. From `backend/apps/server`:

```sh
TOT_WORKER_FIRST_OPEN=1 TOT_WORKER_HISTORY_ROWS=18000 \
  TOT_WORKER_HISTORY_RUNE_BIN=/path/to/baseline \
  TOT_WORKER_HISTORY_AFTER_BIN=/path/to/candidate \
  pnpm exec vp test run src/orchestration-v2/ProjectionStore.test.ts \
  -t 'pages long mixed worker histories' --disableConsoleIntercept
```

`TOT_WORKER_FIRST_OPEN_TAIL` changes the number of trailing non-message rows. `TOT_WORKER_FIRST_OPEN_RUNS` adds historical runs. `TOT_WORKER_FIRST_OPEN_DELAY_MS` controls the hold on each obsolete read. A run with no benchmark variables verifies the actual page content, cursor ordering, and privacy filters on a smaller fixture.
