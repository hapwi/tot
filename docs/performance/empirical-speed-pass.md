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
