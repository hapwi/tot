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

Desktop project and worker feeds also request `append=1` with `delta=1`. When the only item change is a longer assistant reply, the host sends its new text, reply ID, timestamp and prior UTF-8 byte length instead of the whole item. Page metadata still travels with it. Edits, status changes, new rows, completion and reconnects use the usual patch or full page. A reply ID, length or sequence mismatch reopens the feed for a full page. Hosts without `append` ignore it, and clients that do not request it receive unchanged frames.

Desktop retains at most 64 live replies and 900,000 bytes of reply IDs and text per subscription. Live text only extends an existing, streaming assistant row. Find searches visible message text in the transcript. **Earlier** on desktop and **Search earlier messages** on iPhone read up to eight pages per request. The search stops at the nearest earlier match, the end, a stalled cursor or an error. A query change or Stop prevents further reads. The client uses existing history routes and keeps the query local.

## Measurements

| Fixture | Before | After |
| --- | ---: | ---: |
| Live JSON for a 64 KiB answer in 32 equal updates | 1,090,112 bytes | 68,131 bytes |
| Mean time to prepare 1,000 phone messages for display | 70.1 ms | 8.4 ms |

The wire fixture counts uncompressed live JSON only. It excludes event framing, HTTP history reads and other traffic. Run `blood test -k 'live snapshot bounds' --show-output` in `backend/blood`.

The phone fixture used optimized Swift 6.4 on an Apple M4 Mac. Each run warmed up once and projected the same 1,000 messages with 500 timestamps and 334 work groups 20 times. The projection reuses parsed timestamps and local day boundaries and avoids unnecessary pattern matching. Run `bash Tests/run-protocol-checks.sh --conversation-resume --benchmark` in `apps/native` on a Mac. This measures data preparation. It excludes SwiftUI layout, rendering and network time.

## Startup and rendering budgets

Source runs the host budget before the integration tests in the build job. The local suite also runs the desktop rendering budget. Run these focused checks separately from the repository root.

~~~sh
scripts/tot bench-cold --check /path/to/host
cargo test --locked --manifest-path apps/rune/Cargo.toml --no-default-features --lib conversation_render_budget -- --nocapture --test-threads=1
~~~

Pass a development executable or a host bundle directory to the first command. To compare two versions, pass the baseline first and the candidate second. Each side gets an isolated temporary home and store. The first launch initializes the store, then the fixture seeds 5,000 messages. Eight measured rounds alternate launch order and require identical history digests. The last argument is the candidate for the limits.

- Median time to listen must stay within one second. Identity, catalog and the latest 50 messages must arrive within 1.5 seconds at the median, including the time to start curl.
- The host's median resident memory after those reads must stay within 128 MiB. This samples the host process alone and excludes child processes and the desktop client.
- Each round allows 64 KiB for the three HTTP requests and responses, including headers. The fixture uses uncompressed loopback traffic. The separate live reply test limits incremental payload growth.
- The desktop check uses a 1080 × 780 headless window and 512 messages. At most 40 message rows may be built on open or mounted after settling. Each of 12 alternating draft edits and reply appends may rebuild at most two messages. The test also checks that the updated text reaches the view. Timing is reported separately from the deterministic row limits.

### Recorded comparison

Medians from eight alternating runs per version on Linux x86-64 with an AMD Ryzen 9 5900X. The host comparison used the PR base and the updated host, both compiled with Blood 0.0.22 in development mode at optimization level 1. The desktop comparison isolated the change from eagerly building every message to constructing just the rows requested by layout. Both used the same debug Rune fixture without Chromium.

| Measurement | Earlier | Updated |
| --- | ---: | ---: |
| Host listening | 103.59 ms | 62.41 ms |
| Identity, catalog and first history page ready | 187.55 ms | 147.98 ms |
| Time from listening to the end of those reads | 84.75 ms | 87.10 ms |
| Host resident memory after opening | 100,966 KiB | 99,928 KiB |
| HTTP request and response bytes | 49,991 | 49,991 |
| Initial desktop frame | 189.88 ms | 127.10 ms |
| Initial message rows constructed | 512 | 8 |
| Median desktop update per run | 10.26 ms | 8.61 ms |

Most of the gain came before the host started listening. The three reads that followed took 2.35 ms longer at the median. To reproduce that interval, subtract `listeningMs` from `readyMs` in each trial, then take the median for each version. Round only the final results.

The host reuses the schema of unchanged disposable tables and clears their contents at startup. Changed definitions or extra triggers force recreation. Desktop keeps the row keys, search index, reader position and mixed activity cards. The frame measurement covers the headless view and layout path. Display presentation, GPU execution, real provider time and remote network latency are outside these fixtures.
