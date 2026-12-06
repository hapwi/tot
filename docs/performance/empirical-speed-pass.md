# Empirical Speed & Performance Pass (Backend + Host Persistence)

Paired A/B investigation and fixes targeting thread switching smoothness, worker first-readable opening, loading, message send latency, and live streaming overhead.

## Methodology

- **Baseline**: `e21a7c8a7b36ba58fdb5d7718f67a99f9d9efeba` (`main` prior to this branch).
- **Candidate**: `tot/empirical-performance-improvements`.
- **Environment**: Linux x86_64, 24 CPU cores, idle load average `2.09`, Node `v26.14.0`, on-disk WAL SQLite databases (real `readerWorker` path, fresh DB per run).
- **Design**: 5 interleaved alternating pairs (`A1, B1, B2, A2, A3, B3, B4, A4, A5, B5`), fresh process and isolated on-disk WAL SQLite directory per run. Exact canonical output parity (SHA-256 of returned IDs, positions, texts, counts, ordinals, and active thread lists) asserted on every pair (`5/5` identical, digest `fb1b8655fdaf9a11`).
- **Fixture scale**:
  - Project bot thread: 2,500 completed runs, 5,000 messages, 10,000 turn items.
  - Heavy worker thread: 400 completed runs, 6,300 turn items (1,500 trailing tool calls after the latest assistant message).
  - Project fleet: 400 threads in one project (388 settled + 12 active).
  - Host `tot.sqlite`: 20 sequential `store.set()` calls, 10-write `store.transaction()`, and 50 unchanged `rememberMedia()` refreshes.

## Paired Before/After Results (n = 5 interleaved pairs)

| Boundary | Baseline median (min–max) | Candidate median (min–max) | Improvement | Primary limiter before |
| --- | --- | --- | --- | --- |
| Host `tot.sqlite` 20 sequential `store.set()` | `45.26 ms` (`38.79–53.63`) | `0.91 ms` (`0.77–1.02`) | **50.0× faster** | Default `PRAGMA synchronous = FULL` fsyncing every write on Node main thread |
| Host `tot.sqlite` 10-write `store.transaction()` | `2.26 ms` (`1.95–2.47`) | `0.22 ms` (`0.19–0.28`) | **10.4× faster** | Same per-commit fsync in `src/store.ts` |
| Host `rememberMedia` (50 unchanged rows) | `0.54 ms` (`0.44–0.63`) | `0.32 ms` (`0.26–0.48`) | **1.7× faster** | Unconditional regex scan + `JSON.parse`/`JSON.stringify` equality check |
| Project chat cold open (2,500 runs / 10k items) | `140.77 ms` (`135.60–147.26`) | `88.97 ms` (`85.50–97.71`) | **1.6× faster** | Duplicate 10k-row `turn_items` scan + 2,500 correlated `NOT EXISTS` + decoding all 2,500 runs |
| Project chat warm switch (2,500 runs / 10k items) | `100.82 ms` (`98.31–104.59`) | `5.43 ms` (`4.95–6.17`) | **18.6× faster** | Full 5k-message / 10k-item rebuild + `localeCompare` + full 2,500-run decode on every switch |
| Project chat live streaming tick (after `turn-item.updated`) | `96.80 ms` (`94.72–101.10`) | `5.50 ms` (`4.68–7.31`) | **17.6× faster** | Full rebuild of entire conversation history every 150 ms during streaming |
| Project chat `subscribeThread` initial snapshot | `10.58 ms` (`10.23–14.59`) / `203.6 KB` | `0.43 ms` (`0.39–0.46`) / `1.3 KB` | **24.5× faster**, **155× smaller** | `ThreadUpdates` requested a 400-row bounded snapshot and discarded the entire projection |
| Heavy worker first-readable open (400 runs / 6.3k items) | `9.20 ms` (`8.02–9.80`) | `2.90 ms` (`2.74–3.37`) | **3.2× faster** | `loadReadableThread` decoded all 400 runs, all runtime requests, and all context transfers even for `runLimit: 1` |
| Heavy worker `subscribeThread` initial snapshot | `12.01 ms` (`11.76–14.44`) / `542.1 KB` | `0.42 ms` (`0.38–0.45`) / `1.3 KB` | **28.3× faster**, **405× smaller** | `ThreadUpdates` requested and discarded a 542 KB bounded snapshot on every worker open |
| Send `Orchestrator.dispatch("message.dispatch")` (2,500 runs) | `37.55 ms` (`36.90–44.43`) | `5.86 ms` (`4.71–6.19`) | **6.4× faster** | `readCanonicalProjection` ignored `recentRunIds` when loading runs inside the exclusive SQLite write transaction |
| Send pre-flight `projectSnapshot` (400 threads: 388 settled) | `28.26 ms` (`25.24–30.70`) | `2.18 ms` (`2.06–2.27`) | **13.0× faster** | Loaded all 400 threads (including 388 settled) and grouped all turn items + joined all runs for `item_count` |

Combined server-side boundary latency on primary user flows:
- **Warm project chat switch + live SSE subscribe**: `111.40 ms` → `5.86 ms` (**19.0× faster**, **155× less subscribe payload**).
- **Heavy worker first-readable open + live SSE subscribe**: `21.21 ms` → `3.32 ms` (**6.4× faster**, **405× less subscribe payload**, plus eliminating the discarded 8-message identity read on `?updates=1`).
- **Project chat send path (`projectSnapshot` + `message.dispatch` + host store tx)**: `68.07 ms` → `8.26 ms` (**8.2× faster** before provider network latency).

## Changes Implemented

1. **Host WAL persistence (`src/store.ts`, `src/artifacts.ts`)**: Enabled `PRAGMA synchronous=NORMAL`, `temp_store=MEMORY`, and `cache_size=-16000` on `tot.sqlite` (matching the backend WAL configuration), and fast-pathed `rememberMedia` to skip regex matching on plain messages and avoid `JSON.parse`/`JSON.stringify` when the stored row matches.
2. **Shell snapshot & run indexes (`068_PerformanceIndexes.ts`, `ProjectionStore.ts`, `ThreadManagementService.ts`, `ws.ts`)**: Added partial expression index on executed runs (`WHERE status <> 'queued'`) and `(thread_id, status, ordinal DESC)` index; rewrote `selectShellThreadRows` `item_count` to subtract rolled-back run items via indexed lookup instead of scanning and joining all runs; scoped `ws.ts` `projectSnapshot` to `unsettledOnly: true`.
3. **Bounded `message.dispatch` write-lock reads (`ProjectionStore.ts`, `Orchestrator.ts`)**: Filtered `orchestration_v2_projection_runs` by `recentRunIds` under `sinceLastCompaction` with indexed latest completed and handoff-source seeks, fixed `nextRunOrdinal` to use `max(ordinal) + 1`, and guarded `isSupersededWorkerQuestion` and cross-provider switch checks when older runs are outside the bounded window.
4. **Bounded `t3_thread_read` metadata (`ProjectionStore.ts`, `Orchestrator.ts`, `ThreadManagementService.ts`, `OrchestratorMcpService.ts`)**: Added `recentRunLimit` and `getRunCount(threadId)`, always filtered `runtimeRequestStatuses: ["pending"]`, and loaded older page-referenced runs and `contextTransfers` lazily only when needed.
5. **Single-scan + cached `readProjectConversation` (`ProjectionStore.ts`)**: Eliminated the duplicate 10k-row `turn_items` scan, 2,500 correlated `NOT EXISTS` subqueries, JS `localeCompare`, and full-array slice mapping; added a bounded 16-entry LRU index cache validated against `(PRAGMA data_version, total_changes(), counts)` with an immutable prefix boundary so live streaming refreshes only scan the active tail and rollbacks/mutations invalidate cleanly.
6. **Minimal live-update subscribe snapshot (`orchestrationV2.ts`, `chat-contracts.ts`, `ws.ts`, `thread-updates.ts`, `server.ts`)**: Added opt-in `acceptMinimalSnapshot` on `orchestration.subscribeThread` so `ThreadUpdates` receives `thread` + `snapshotSequence` (~1.3 KB) instead of generating and discarding 200 KB–1.2 MB bounded snapshots on every thread switch/open, and replaced the discarded 8-message `workerMessages` identity read in `src/server.ts` `?updates=1` with a 1-item metadata read.

## Honest Limits

- **Not 100× app-wide**: Specific boundaries reached 10×–50× latency improvements and 155×–405× subscribe payload reductions, while cold first-ever reads of a 2,500-run project conversation remain `88.97 ms` (1.6× faster) because all 5,000 messages and transcript items are scanned once to construct the initial index.
- **External latency remains dominant for full reply delivery**: Time-to-first-token and full response delivery remain bounded by external LLM provider latency (seconds) and client/network round-trip time.
- **Intentional burst coalescing**: `ThreadUpdates` retains its `150 ms` trailing cooldown after an immediate first wakeup to avoid flooding SSE clients during rapid bursts.
- **Scope**: Benchmarks measured isolated on-disk host and backend paths directly; live desktop Rune frame timings against a running host/UI checkout were not measured in this pass.

## Intermittent "Reconnecting to Tot’s conversation backend…" Investigation

Read-only inspection of the running host and backend logs during the user-reported disconnect (`2026-12-06 03:08:31 -0700` screenshot on a project chat showing `4 workers in progress`, `Tot is working`, and `Reconnecting to Tot’s conversation backend…`) confirmed the backend process (`tot-chat`, port `4319`) never crashed or restarted (continuous uptime 1h40m).

### Observed Root Causes (Read-Only Trace & Stall Log Evidence)

- **19.2 s event-loop stall 34 s before the screenshot**: `event-loop-stalls.ndjson` recorded `delayMaxMs: 19166` at `03:07:57 -0700` (`cpuUserMs: 9584, cpuSystemMs: 9614`), along with recurring 2–11.8 s stalls. Any stall or lock wait exceeding Rune's 15 s `history_client` timeout (`apps/rune/src/host.rs:735`), `ThreadUpdates`'s 12 s opening timeout (`src/chat/thread-updates.ts:174`), or `t3.ts`'s 15–20 s MCP timeout (`src/t3.ts:207, 396`) surfaces as `HistoryError::BackendUnavailable` -> `HistoryNotice::Reconnecting` even though the backend stays up and host catalog SSE keeps showing live workers.
- **Unindexed main-thread `turn_items` scan in `mcp.pendingQuestions` (`t3_pending_request`)**: Live backend traces (`server.trace.ndjson.1..4`, 68,266 spans) captured `mcp.pendingQuestions` running 774 times in ~10 minutes and holding the main SQLite writer connection for up to `9,054 ms` (`sqlite: 8,694 ms`, `db.lock_wait_ms: 0.003`) because `orchestration_v2_projection_turn_items` lacked a partial index for control types (`user_input_request`, `approval_request`, `secret_request`, `run_interrupt_request`, `error`, `subagent`), `pendingQuestions` eagerly loaded `runs` and `turnItems` even with zero pending `user_input` requests, and `getProjectThreadRecords` ran on the main writer connection.
- **Uncached native V2 thread lookups in `LegacyV1ThreadImporter.ensureTranscript`**: `orchestration_v2_legacy_imports` was queried 3,194 times (`126.7 s` cumulative, up to `10,160 ms` waiting on `db.lock_wait_ms: 10,155 ms`) because `confirmedTranscriptThreadIds` only cached migrated V1 threads (`imported !== undefined`) and skipped caching native V2 threads (`imported === undefined`).
- **Single read-only worker head-of-line blocking**: `NodeSqliteClient` serialized all `NodeSqliteClient.readOnly` calls through a single reader worker (`Semaphore.make(1)`). When `ThreadSearch.search` took `7,866 ms` scanning `orchestration_v2_projection_messages`, concurrent `subscribeShell`, `loadShellSnapshot`, `ensureLegacyTranscript`, and `includeProjectBotCompletions` queued behind that semaphore for `6.2–10.3 s` (`db.lock_wait_ms: 10,328 ms`).

### Fixes & Isolated Verification

1. **Lazy bounded WAL reader worker pool (`backend/packages/shared/src/nodeSqliteClient.ts`)**: Replaced the single reader worker semaphore with a lazy pool (`readerPoolSize = 3`, confirming WAL readiness on slot 0 before fanning out), plus `PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000;` on reader workers. Verified with a concurrent read-only transaction unit test (`nodeSqliteClient.test.ts`, 32/32 passed) and an isolated benchmark showing `getThreadShell` completing in **`2.16 ms`** (`1.82–2.67 ms`) concurrently while a full-table `ThreadSearch` scan runs on another reader slot.
2. **Partial index + fast-path `pendingQuestions` (`069_TurnItemsThreadTypeIndex.ts`, `ProjectionStore.ts`, `threadAccess.ts`, `handlers.ts`)**: Added `orchestration_v2_projection_turn_items_control_type_idx ON orchestration_v2_projection_turn_items(thread_id, ordinal, turn_item_id) WHERE type IN (...)` (verified via `EXPLAIN QUERY PLAN` using `control_type_idx` with zero sort and preserving `user_message_idx`), short-circuited `pendingQuestions` when no pending `user_input` runtime requests exist, and routed read-only projection methods (`getTimelinePage` all views, `getThreadShell`, `getShellSnapshot`, `readShellSnapshot`, `getThreadSnapshotWindow`, `ThreadManagementService` read paths) through `NodeSqliteClient.readOnly`. Isolated 10k-item `user_input_request` lookup dropped from `16.25 ms` (warm RAM, main writer) to `1.27 ms` (off main thread, **12.8x faster** even in RAM; avoids full-table disk scans up to `8.69 s` in production).
3. **Native V2 cache in `LegacyV1ThreadImporter.ts` + ASCII prefilter in `ThreadSearch.ts`**: Cached native V2 threads (`imported === undefined`) in `confirmedTranscriptThreadIds` (invalidated on `reconcileShells` insert; 100 calls measured at `0.083 ms`, **0 SQLite queries**) and added a raw `payload_json LIKE` prefilter for plain unescaped ASCII queries in `ThreadSearch.ts` (`26.89 ms` -> `19.93 ms`).
4. **Rune live SSE precedence over stale timed-out polls (`apps/rune/src/lib.rs`)**: Prevented a fresh live SSE `streamed` page from being discarded when a stale HTTP poll returns `Err(HistoryError::BackendUnavailable)` on the same tick.

