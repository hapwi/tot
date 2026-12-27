# What Tot loads when a conversation opens

Tot does not send the whole transcript on a normal open. Some bounded responses still do work proportional to the full history on the host. This audit uses Tot main after #1589, #1646, #1666, #1671, #1653 and #1672, and the read-only T3 Tot Checker checkout at `408f2ec652`. The comparison is of source behavior. No installed T3 or Tot instance, live transcript, or device was used.

## T3 Tot Checker

- `apps/server/src/ws.ts` sends `getThreadSnapshotWindow` to clients that negotiate bounded snapshots, then tails stored events. `ProjectionStore.ts` seeks ordinary local windows, including older ones, around timeline keys. Forks and complex visibility and jump cases can use a full index. Work details can be deferred and loaded separately.
- `packages/client-runtime/src/state/threads.ts` retains or persists an environment-and-thread scoped projection with its sequence. A warm visit can request replay instead of taking a new snapshot. The server limits replay by event count and raw/projected bytes, resumes live after the measured high-water mark, and replaces pruned or unsafe cursors with a snapshot.
- `apps/web/src/components/chat/MessagesTimeline.tsx` uses LegendList for row virtualization and restores anchors using stable entry keys. The Nitro mobile `ThreadScreen.tsx` uses a native list and only applies changed row versions. Retaining rows still costs memory even when only the viewport is mounted.

## Tot paths

| Surface | What travels and renders | Work beneath the page |
| --- | --- | --- |
| Main in Rune and host web | Rune opens `/api/messages?limit=50&view=native`. The host feed also embeds a bounded page. `StateProjector.messages` uses the SQLite timeline index, the existing created-time/row ID cursor, and bounded row enrichment. In-flight reply previews are separate. | One public-fact repair per session identity per process previously loaded the engine compatibility snapshot. That snapshot is bounded on the wire, but it still builds unrelated run and timeline state. The repair now uses an indexed fact cursor. A page stops at 50 records or about 1 MiB of stored JSON, with a single oversized record allowed so paging still progresses. Restoring older facts does not read run traffic or tool payloads. |
| Main in iPhone | `TotStore.refresh` requests up to 150 saved messages. Earlier messages use a distinct `/api/messages` cursor. The live conversation socket follows Main by sequence, and the SwiftUI transcript initially mounts a recent slice and expands it toward older batches. | The same host fact repair applies. Revisions coalesce state refreshes. The live recovery and saved page are separate reads and can overlap. Expanded history is retained for the active reader, while the persisted snapshot holds a recent 150-message slice. |
| Project bot in Rune and iPhone | `/api/agent` calls the project-conversation MCP view for 50 rows. It has numeric positions and preserves queued/verifiable sends and project-only visibility. #1671 reuses in-flight Rune reads. #1653 sends per-reader authorized deltas from an exact base. A reconnect can start from a fresh page. | `readProjectConversation` filters the transcript, including coordination and pending messages, before assigning positions. It still scans conversation metadata to reconstruct those positions. New partial indexes skip unrelated activity bodies and seek partial replies. The 50 chosen payloads are now looked up by primary key instead of scanning the thread again. A live delta can still cause a fresh server window read per reader. |
| Persona and owned worker in Rune and iPhone | The same HTTP route requests messages or worker-progress, with different filters. #1589 already bounded common worker recent/earlier reads and can supply a separate, non-unread excerpt. Persona recent/earlier and worker forward catch-up now use the same local indexed strategy. | Clean local timelines seek through ordinal ranges and decode selected rows. Counts and positional offsets still walk an index. An unusually sparse page or excerpt can inspect more entries. Run-fork, rollback, cancellation, superseded-attempt, exact-item and other complex reads retain the canonical visibility path. The MCP envelope can still read all runs, requests or transfers before slicing recent run metadata. External worker APIs keep their supported metadata plus forward-page contract. |
| Direct web and native conversation sockets | `web/src/lib/chat/thread.ts` and `ConversationSocket.swift` negotiate bounded snapshots and resume by sequence. The web client can race an HTTP window against its first socket snapshot. Web message rows use LegendList. | Tot's engine bounds normal snapshot payloads and replay, but some window and shell counts scan covering indexes. Generic older `/history` still rebuilds the visibility index for its opaque cursor. The additional payload lookup for the chosen page now seeks by item and source thread. |

Rune only virtualizes qualifying cold Main/project tail layouts (#1646). Its unread and saved-position paths can lay out all loaded rows. #1666 restores the first visible row key and its viewport offset instead of assuming the same measured pixel offset across layouts. iPhone mounts slices and keeps previously requested pages. Neither reader needs to fetch the whole saved transcript to render the viewport. This change does not replace either renderer, change a cursor format, store new client history, or change unread, authorization, send, or reconnect rules.

## Isolated fixture results

Five fresh Main host processes with no provider returned 50 of 5,000 synthetic SQLite messages. The history response was 49,111 bytes. Median loopback time was 29.73 ms, with a 27.12 to 33.79 ms range. This measures the route, body read, and decode. It does not measure engine repair or first paint.

The SQLite projection fixture has 18,000 synthetic turn items, 6,000 saved conversational messages, 53 published/addressed Main facts, and 4 KiB of output on each command row. Database setup and index construction are outside the timed region. Twelve alternating reads per paired comparison used one in-memory database. The generic fallback and seek variants returned identical row identities, positions, bytes and cursors. The Main comparison measures projection work before wire encoding, not equivalent output bytes or UI latency.

| SQLite read | Before median and range, ms | After median and range, ms |
| --- | ---: | ---: |
| Persona recent | 101.56 (91.60–122.13) | 7.60 (6.03–8.30) |
| Persona earlier | 102.76 (100.16–118.11) | 5.92 (5.07–6.78) |
| Worker forward catch-up | 108.54 (101.91–149.65) | 7.67 (6.43–8.75) |
| Project recent | 699.49 (579.29–748.56) | 60.75 (57.40–65.79) |
| Main fact repair data source | 16.37 (12.08–18.12) | 2.05 (1.57–4.39) |

Project numbers compare separate six-run blocks before and after the join change. Indexes alone did not account for the gain. `EXPLAIN QUERY PLAN` showed SQLite putting the whole thread first and then scanning the JSON page IDs for each item. Keeping the page ID list outermost changed the plan to a primary-key seek for each chosen row. The recent projection stayed at 50 rows and 30,844 bytes. This is strong evidence for removing a scan, not a native click-to-frame or remote latency measurement. The original #1589 worker tail also remained indexed in a separate 18,000-item run. Its median was 6.65 ms against 106.89 ms with the exceptional full-index path forced.

Run `scripts/tot bench-cold /path/to/staged-host` for the Main loopback baseline. From `backend/apps/server`, run `TOT_BOUNDED_HISTORY_ROWS=18000 pnpm exec vp test run src/orchestration-v2/ProjectionStore.test.ts -t 'seeks local transcript' --disableConsoleIntercept` for the synthetic projection comparison. Pre-join timing needs the original join order. No test reads production data.

## Follow-up after #1677

The read-only T3 reference at `1d26e2e6fc` seeks older local pages by item identity and resolves earlier turn starts through scoped reads. It derives numeric positions from an index count and known hidden keys. Its full index remains available for inherited rows and unresolved cursor or jump cases. Tot uses the same bounded approach for ordinary local older pages, but keeps its existing visibility rules and cursor fallback.

For a proven local anchor, Tot reads at most 502 timeline metadata rows. This includes the anchor and one older sentinel beyond the 500-row turn budget. The exact fallback rank still requires a covering index count. Prefix probes read the human-input index or seek inputs by run. The first probe can walk a long prefix of non-human inputs. Older interrupt requests are fetched only for runs in the returned page. A rolled-back, cancelled, or superseded status alone no longer forces the whole-index path when it does not hide a row. A real hidden row, a run fork, an unresolved identity, or a targeted jump still uses the canonical path. A numeric exact-item read also retains its existing fallback.

Project bot pages still compute exact totals and numeric positions after joining public messages to provider items and suppressing duplicate updates. A positional seek before that filter can miss visible messages or change the returned positions. Keeping the current metadata scan also preserves queued inputs, private coordination filtering, and partial replies. The selected project payloads already use keyed lookups. This follow-up does not add a persisted visibility rank or cache.

The 18,000-item in-memory fixture alternates six reads on each path. Adding one genuinely hidden row forces canonical fallback without changing visible output. Row identities, positions, payloads, and cursors match. The table reports medians and observed ranges in milliseconds. This measures the projection request through materialization. It does not measure network or first paint.

| Read | Full index median (range) | Bounded median (range) |
| --- | ---: | ---: |
| Generic older page | 88.23 (78.32 to 105.41) | 9.25 (7.06 to 13.11) |
| Worker forward catch-up with a historical exceptional run | 85.92 (80.73 to 88.26) | 5.49 (4.92 to 6.33) |

On the unchanged project path, the six indexed earlier reads had a median of 53.35 ms (47.00 to 62.54). SQLite plans for the generic window show an ordinal and item ID range seek and a covering rank count. The full path walks the entire thread range to read metadata. The fixture's statement shapes and matching outputs support the work reduction independently of machine load.

From `backend/apps/server`, rerun `TOT_BOUNDED_HISTORY_ROWS=18000 vp test run src/orchestration-v2/ProjectionStore.test.ts -t 'seeks local transcript' --disableConsoleIntercept`.
