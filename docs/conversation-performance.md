# Conversation performance and recovery

## What changed

| Path | Failure or cost | Current behavior |
| --- | --- | --- |
| Live replies | Every text update retransmitted the active run. Desktop rejected lines over 132,000 bytes even though the host allows 900,000 bytes of live JSON. | A subscriber can request incremental text. Desktop parses it on the feed thread and wakes the window once for pending text. |
| Reconnect | A delayed fragment could replace a shorter final answer. A burst of messages could move past the entire recent window. | Completed history wins. A missing text offset forces a fresh subscription. A missed window gets a new paging cursor, and desktop fetches one page to repair the gap. |
| Desktop history | The initial ten-message page could leave a long conversation laying out every row after paging. An instant jump also disabled anchoring during the next update. | Eligible paged conversations use virtual rows from the first frame. A gesture toward the top requests a page. Programmatic jumps and restored positions leave paging alone. |
| Desktop composer | Changing channels reconstructed a draft from text alone. | Each unsent draft keeps its selection and undo history in memory across main chat, project chat and Mini Chat. |
| iPhone | Hosts could return a cursor the phone ignored. Paging disabled the composer. Overlapping reads could arrive out of order. | Both cursor formats work. Paging has its own progress state. A host revision or the order of successful requests determines which snapshot wins. |
| Worker activity | A recent read numbered and filtered an entire thread before returning 50 activities or eight messages. | For threads over 512 items the host tries the newest 128 entries first. The full query handles older pages, sparse results and missing earlier replies. Hidden entries still count toward positions. |
| Paired connections | Each idle reader opened a credential transaction every 120 ms. | An unchanged, silent feed can skip that transaction until credential expiry or the 15-second heartbeat. Device changes invalidate the idle check. Every delivery still checks access. |

## Live reply contract

Clients opt in with `delta=1`. Existing subscribers continue to receive snapshots. The host filters private facts before comparing text. It sends an append only when the last streaming reply extends the previous text and the reply identity, run metadata, other replies and subscribed activity are unchanged. The offset counts UTF-16 units, including two for characters outside the basic multilingual plane.

The host sends a snapshot after a correction, metadata change, completion or reconnect. The 900,000-byte limit also applies to the reconstructed snapshot, including JSON escaping. If a snapshot cannot be sent, the host discards that base and clients can still read durable history. Project and worker feeds keep their separate page limits and access checks.

Desktop retains at most 64 live replies and 900,000 bytes of reply IDs and text per subscription. Live text only extends an existing, streaming assistant row. Find searches visible message text in the transcript. **Earlier** on desktop and **Search earlier messages** on iPhone read up to eight pages per request. The search stops at the nearest earlier match, the end, a stalled cursor or an error. A query change or Stop prevents further reads. The client uses existing history routes and keeps the query local.

## Measurements

| Fixture | Before | After |
| --- | ---: | ---: |
| Live JSON for a 64 KiB answer in 32 equal updates | 1,090,112 bytes | 68,131 bytes |
| Mean time to prepare 1,000 phone messages for display | 70.1 ms | 8.4 ms |

The wire fixture counts uncompressed live JSON only. It excludes event framing, HTTP history reads and other traffic. Run `blood test -k 'live snapshot bounds' --show-output` in `backend/blood`.

The phone fixture used optimized Swift 6.4 on an Apple M4 Mac. Each run warmed up once and projected the same 1,000 messages with 500 timestamps and 334 work groups 20 times. The projection reuses parsed timestamps and local day boundaries and avoids unnecessary pattern matching. Run `bash Tests/run-protocol-checks.sh --conversation-resume --benchmark` in `apps/native` on a Mac. This measures data preparation. It excludes SwiftUI layout, rendering and network time.
