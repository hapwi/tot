# Rune worker history on cold navigation

## What the two screens mean

Tot 1.14.0 is `f8308fc4593a94d69275f3f588c31d04b8ba6f10`. The worker read and Rune transcript code also match on `main` at `9e29de626d7c22e8c608dff0c9b2ed8e29203f9e`. Changes from #1568 (`d8928c32e`) moved project and worker history out of the background queue and let Rune show a safe cached visit. #1578 (`330bcb1d3`) stopped cold chat startup from waiting for background readiness or another poll. Neither changed the worker timeline query or which rows fill a page.

- **Loading conversation…** means Rune has not landed the new transcript. On a first visit there is no local transcript to show. A return visit may also wait when Rune needs fresh data to place the unread divider. The screenshot alone does not say whether the host, connection, database, unread lookup or renderer was waiting.
- **Load earlier** above **50 work steps** means a read succeeded. The recent page has 50 displayable activity rows, not 50 messages plus activity. A long run can push every message past the cursor. The run's **Working** receipt is separate from history. Private reasoning and coordination remain intentionally absent.
- A successful empty page, a page without displayable rows but with an older cursor, a temporary backend error and a confirmed loss of access are distinct. An authorization failure while paging clears private cached rows just as it does on a recent read.

## Changes and limits

The common local-worker tail uses the existing ordinal index, a count and bounded reverse batches. It retains the existing canonical numeric positions, including gaps for filtered rows. The first and preceding pages still use the same authorization and `worker-progress` filter. Run forks and threads with visibility exceptions still use the canonical full-index path. This keeps inherited history and rollback or retry semantics without a schema migration. The change does not optimize the exceptional fallback, exact-item reads, or external worker hosts.

If the recent page contains only activity, the host supplies the nearest earlier conversation item separately. Rune labels the excerpt as earlier, retains the intervening page cursor and removes the excerpt when paging reaches that item. The excerpt never advances a read receipt. Prepending a page preserves the key of an already loaded work group. Worker transcript rows stop fading over the next thread, and a successful foreground read counts as the current poll so another read isn't issued immediately.

Rune still uses a bounded in-memory cache partitioned by the exact conversation target. There are two blocking foreground reads per window. If both are occupied, the newest selection can still wait for a slot. A recent refresh that no longer joins the displayed window uses a new cursor rather than pretending the history is contiguous. These tests do not establish a latency ceiling for remote hosts, unusually sparse histories, or a busy provider.

## Measurement

The fixture uses 18,000 projected items, a mix of assistant messages, private reasoning, coordination and commands with 4 KiB of recorded output. A burst of work at the end leaves 50 activity rows and no message in the first page. Six alternating pairs used the same data. The comparison side forced the canonical full-index path and omitted the new excerpt from the response. Both sides used the same debug Rune executable. In a separate pre-change run the first 1.14.0-equivalent projection took 112.02 ms and five repeats took 54.69–63.02 ms.

Numbers are median milliseconds, with minimum–maximum in parentheses:

| Stage | Full index | Indexed tail |
| --- | ---: | ---: |
| SQLite projection, first page inside the cold read | 74.39 (61.45–74.59) | 4.35 (3.80–5.80) |
| MCP read and safe presentation, first page | 79.02 (65.90–86.42) | 8.66 (7.73–12.20) |
| Loopback HTTP handler, first page | 79.74 (66.52–88.23) | 9.27 (8.26–12.87) |
| Team click to landed Rune frame, first visit | 132.68 (111.53–140.89) | 70.69 (65.50–77.37) |
| Load earlier click to landed Rune frame | 133.72 (116.30–142.54) | 70.35 (63.62–72.16) |
| Cached Rune revisit, first frame | 20.88 (18.57–21.95) | 19.60 (17.85–24.38) |
| Cached revisit, through fresh read and frame | 110.49 (97.18–127.83) | 56.80 (53.67–63.76) |

All 12 native runs passed with zero loopback HTTP errors. The read path uses the SQLite projection, the real MCP service and wire schema, the host's `readThreadWindow` and Rune's authenticated-reader code with a synthetic endpoint. The loopback harness supplies the project scope and skips the production host catalog, network authentication, subprocess bootstrap and migration costs. Measurements use Rune's offscreen frame, not GPU scanout. The median 80 ms server stage was the biggest measured cost in the baseline. Once that shrank, click handling, frame pumping, JSON transfer and landing the native view accounted for most of the observed wait. Cached paint ranges overlap.

For a repeat, run the focused Rune worker history tests and then set `TOT_WORKER_HISTORY_ROWS=18000` and `TOT_WORKER_HISTORY_RUNE_BIN` to that test executable. From `backend/apps/server` run `pnpm exec vp test run src/orchestration-v2/ProjectionStore.test.ts -t 'pages long mixed worker histories' --disableConsoleIntercept`. Without either variable, the test walks every cursor in a shorter fixture and compares the actual row positions to the expected visible sequence. Set `TOT_WORKER_HISTORY_SNAP_DIR` to a writable scratch directory on the shorter run to capture the two actual Rune views.

## T3 reference

Read-only comparison at `4d0cf5061ca6e9ada9a4a1d4ee6869ded4ae891a` in the T3 checker checkout:

| Stage | T3 checker | Rune 1.14.0 |
| --- | --- | --- |
| First read | `apps/server/src/ws.ts` sends a bounded `getThreadSnapshotWindow` and follows the stored event stream when the client negotiates paging. `ProjectionStore.ts` reads indexed local windows, falls back for complex timelines, and can defer work. | `/api/agent` calls MCP `t3_thread_read` for a 50-row worker-progress window. The projection rebuilt the visible index before selecting and decoding the page. |
| Earlier rows | `readThreadHistoryPage` uses an opaque history cursor and can fetch work details separately. The generic MCP `getTimelinePage` also has a local indexed path, but isn't what the web chat opens. | Numeric `beforePosition` pages the same filtered view. Rune preserves that contract rather than reusing T3's unrelated history cursor. |
| Revisit and updates | `packages/client-runtime/src/state/threads.ts` restores retained or persisted detail scoped by environment and thread. `subscribeThread` can replay after a known sequence, with snapshot/HTTP recovery. | In-memory history only, with scoped backend event hints and polling for a new bounded page. |
| Paint | `apps/web/src/components/chat/MessagesTimeline.tsx` renders a virtual `LegendList` with stable row identities, retained scroll, and anchor restoration. | Rune lays out the rows loaded by paging and reuses memoized plain message rows. The first page is bounded. This patch fixes row identity/transition bugs without adopting a different list renderer. |

T3's windowed reads and retained client state are comparable design choices. The exact UI payload, cursor, stream, renderer and privacy projection are not equivalent. No timing was taken against a running T3 app, so this does not establish parity or instantaneous switching.
