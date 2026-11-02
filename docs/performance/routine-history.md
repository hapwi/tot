# Routine history investigation

The history click previously made a separate GET after the routine list loaded. That read had no request deadline. An error left the history value null and the UI continued to show Loading. Open history never followed the list's 15-second refresh. The server read at most 20 indexed SQLite rows without consulting a provider. Scheduler reconciliation runs every five seconds.

Five read-only requests against the installed 0.8.3 host returned one completed run with HTTP 200. Durations were 188.02, 271.70, 2362.09, 23.90 and 9.29 ms. Median was 188.02 ms. These measurements do not reproduce the reported long wait or establish whether transport, request scheduling or host contention caused it.

The changed UI requests history with the initial routine snapshot. Opening History makes zero additional requests. Initial reads have an eight-second deadline; failures preserve previously loaded data and expose the page refresh action. Snapshot refreshes update the expanded history too. Reads project durable runner status without dispatching or updating stored runs. History remains bounded to 20 rows per routine; no historical records are removed.

A five-read disposable single-run fixture took 0.163, 0.124, 0.105, 0.108 and 0.109 ms. This is a local snapshot measurement, not a production before/after speedup. The installed host was not updated. No browser acceptance or end-to-end speedup is claimed.

## Completion and delivery

Persona success previously meant that the provider reported completed and its reply was accepted into the main chat. It did not prove the requested work was fulfilled. The investigated run completed and its reply was present in both the main native message/turn-item projection and Tot's local message mirror. The reply reported a missing prerequisite and said the requested account operations were not performed. Why it was absent from the user's view remains unresolved.

The UI now says Run finished and explains this distinction. Future persona results retain their exact reply and delivery identity for History. A failed relay stays unconfirmed and retries the same fact ID without reexecuting the routine. Native failures, interruptions, cancellations and empty completed replies report failure. Older rows remain unchanged and do not receive fabricated or inferred outcomes. This change does not infer goal success from reply prose.

## Focused regression check

`node --test test/routines.test.ts test/personas.test.ts`

Checks cover read-only fresh snapshots, bounded history retention, delivery retry without reexecution, exact outcome text, empty replies, failure statuses and the existing scheduling regressions. Native command item IDs were not exposed by the shell tool; Tot must verify its native command evidence separately.
