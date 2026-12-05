# Rune project chat and worker refresh

The public v1.12.0 tag and release target both resolve to `9ab9344088f061a3a4e6026ab85782dfc5d2be3d`. The affected Rune and host code matches that release at the assigned base. These checks use synthetic data and loopback endpoints.

## What blocked the screen

| Path | Released behavior in the fixture | With this change |
| --- | --- | --- |
| Worker status after an authoritative shell frame arrived | Median 2,296 ms (2,221–2,519 ms) | Median 17 ms (12–22 ms) |
| Settled inventory from the same frame | Median 2,297 ms (2,222–2,520 ms) | Median 18 ms (13–23 ms) |
| Project transcript with all four background readers held | No transcript by 758 ms. The composer was available. | The transcript painted in about 0.2 s while the readers stayed held and worker status was still pending. |
| Return to a worker with a read receipt matching the cached transcript | The loaded cache was hidden until the new history request finished. | The cached transcript paints while the new request is held. New replies still get an unread boundary, and access failures clear cached history. |
| Two loaded images replaced by a queued history echo | 0 of 2 previews reused. The reserved tile showed Loading image. | Both decoded previews survive the echo. Download and lightbox requests still address the authorized native attachment. |

The first two rows time five runs per side of the actual host shell observer and the exact status or Settled result. The frame has 1,203 threads, 300 settled workers, and 13 personas. It does not include database snapshot generation, WebSocket transfer, or rendering. Both revisions return the same results. The baseline performs 22,565 persona list reads across five runs because each ownership lookup reloads persona files and bindings. The new lookup indexes registrations once per frame. The range strongly separates the two sides even though they ran in separate blocks.

Rune receives small event hints and rereads the bounded transcript or channel catalog as needed. A five-second poll backs up missed hints and reconnects. Fresh history reconciles by exact message identity and only invalidates the view when its contents change. The queued image stayed on the same row key. Its separate cache missed because the attachment changed from the local photo ID to a native ID and thread/item address. The host now relates them using the recorded upload receipt. The client does not guess by name, order, or byte size. No evidence establishes a whole-window render regression or how long snapshot generation took on the installed host.

## What the T3 reference does differently

The read-only T3 reference at `b341950939111e0803ed6e4b4912dcdc303e38f8` restores environment shell rows from its cache, checks their origin and schema compatibility, then resumes the event stream after the saved sequence when eligible. A cold or incompatible cache uses the authenticated snapshot endpoint. Its parser decodes shell rows while deferring pull-request data. The thread view restores bounded detail by environment and thread ID, then follows that thread's stream. Recent settled rows can arrive in the boot shell while older pages are fetched when the shelf is expanded. Timeline rows use stable IDs and memoized leaf components. See `packages/client-runtime/src/state/{shell,shellSnapshotHttp,threads}.ts` and `apps/web/src/state/olderSettledShelf.ts` in the reference.

Tot keeps its existing host, authorization and cursor contracts. It uses separate foreground reads for history and catalog, reuses exact conversation cache entries, and keeps a known Settled list across catalog reads that did not request it. A fresh empty list still replaces it. Cold opens without a safe cache must wait for an authorized read, and a worker visit with an uncertain unread boundary still waits for history rather than flashing the latest transcript. No timing comparison to a running T3 app was made.

## Settled retention and worker activity

Settling or collapsing does not delete data. Team shows still-settled, nonarchived, nondismissed direct workers for the registered project bot, with no shelf age cutoff or count cap. Tot does not expose a bulk Settled-delete or transcript-space reclamation control here. The separate managed-worktree cleanup can reclaim disposable checkout space after it verifies recorded owners and safety gates. Native worker Delete tombstones the thread and can clean attachments, previews and terminals. It does not hard-delete the stored transcript or guarantee database space reclamation. The controls remain unchanged.

The worker-only presentation reports failed steps separately from the run result. A nonzero recorded exit is a failed command even if a provider called the execution complete. An interrupted command remains interrupted. Safe categories and exit codes are shown without command arguments, paths, output, or reasoning. Later successful steps do not establish that an earlier failure was recovered.
