# Runtime investigation, 2026-10-21

Tot remains a wrapper around T3's native execution, conversation and streaming. These
changes target the companion's observation and browser bridge; they do not replace
T3's execution state, change its checkout or upgrade Tot's pinned backend.

## Local T3 reference

Inspected `/home/hapwi/github/t3code` at `618761a2d`:

- `apps/server/src/orchestration-v2/LiveStreamBudget.ts` bounds retained live data
  by count and serialized bytes (8 MiB), releases it on subscription cleanup, and
  directs overflow recovery through the last received sequence.
- `ThreadLiveEventCoalescer.ts` coalesces running tool updates in a 50 ms window,
  retaining ordered synchronization and terminal events.
- `utils/subscribeBeforeSnapshot.ts` coordinates snapshot/subscription lifetimes.
- `apps/web/src/lib/lruCache.ts` bounds caches by entries and approximate bytes.

Tot already uses T3's native client/backend for the conversation. At its remaining
bridge, apply the same bounded-stream principle: disconnect a slow SSE consumer
before queued output exceeds 8 MiB, then let the existing reconnect snapshot and
durable revision recover it. Remove client references on response closure. Worker
cursor/running-progress traffic retains its sequence without triggering complete
task projections or recovery; actual status, result and question updates still do.
No Effect dependency or second execution system is introduced.

## Memory evidence and limits

A read-only diagnostic on the local companion at source `d92fbefa` forced collection,
read process statistics, performed 25 state reads and SSE connect/disconnect cycles,
then collected again. No provider turn, worker request or private heap dump was made.

- Collected JS heap: 27,826,992 to 29,324,912 bytes.
- RSS: 265,818,112 to 275,230,720 bytes.
- Active timeout resources: 6 before and after.
- TCP socket resources: 9 to 10, including diagnostic/client keep-alive connections.

This short sample does not establish an unbounded heap leak or prove leak-free
long-term behavior. The unbounded slow-browser write queue was a concrete retention
risk in source, independently of this sample, and is now bounded and tested against
a real HTTP consumer.

Existing controls inspected: prepared statement cache (128 entries), state replay
journal (100 entries / 4 MiB), removal of terminal live-run replies/activity, RPC
request cleanup on exit/disconnect/timeout, and browser/worker socket cleanup.
Durable SQLite history is intentional persistence, not an in-memory cache to delete.

After applying the bounded bridge at `be83f2e9`, two rounds of 25 state reads and
SSE reconnects measured collected heap at 25,716,392 → 26,423,752 → 25,321,128 bytes.
TCP resources stayed at 10; timeout resources declined from 7 to 5 as startup work
finished. This supports cleanup in the exercised reconnect path, while remaining
a short sample rather than a long-running leak guarantee.

## Performance evidence

For a desktop capture, set `TOT_PERF_LOG` to an absolute, new file path before launching Tot on Linux or macOS. Tot writes private JSON lines every five seconds for up to one hour. No extra frames are requested. The samples include time to first workspace view and Chromium compositor draw (microseconds), view and draw counts since the previous sample, tab count, desktop RSS and estimated browser helper RSS and CPU from the operating system's process list. Helper totals cover recognized descendants only and can count shared memory more than once. They are useful for trends, not proof of a leak. No messages, page addresses or process command lines are recorded.

For the most recent main chat send, `chatSendAckUs` records elapsed microseconds until the client receives confirmation. `chatFirstReplyViewUs` records elapsed microseconds until the visible workspace constructs a view containing nonempty assistant text for that send. This includes any wait in the queue and excludes stop notices. It does not measure a compositor draw. Each array contains new samples from that interval. A new send or a change of chat ends tracking of the previous send. Either stage may arrive first, and samples can be absent. No conversation or message identifiers are logged.

On the same saved history, one ordered-instruction summary fell from 880 ms / 37,764
store reads to 75 ms / 1,318 reads with identical output. Prepared-report candidate
recovery found the same nine messages in 38 ms instead of 608 ms. Local state endpoint
samples improved from about 2.9 seconds to 110–121 ms after the earlier changes.
These are path-specific observations, not model-generation or whole-app guarantees.

The PR/timer recovery pass shares a lifecycle snapshot across its synchronous
checks. Unchanged passes now reuse one generation per live Store; every actual
store write invalidates it, including writes inside a transaction and rollback.
Pending-question and worker-subscription targets use the same invalidation rule
and also check their current connection identity. Ordinary read adapters without
a revision remain uncached. Each cache retains only its latest generation.

Idle execution recovery now reads active executions and terminal executions lacking
a result, rather than decoding all historical prompts. Stop recovery reads pending
stops, and guidance recovery reads unsent guidance only. Actual acceptance, holds,
stops and delivery evidence keep their existing guards.
