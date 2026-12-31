# Reply streaming and recovery

This review compares Tot at `71ae25ba4` with [T3 Code main at
`de9b023993`](https://github.com/pingdotgg/t3code/tree/de9b0239937b0103e368d34dd16842b3f8b5687e).
Tot owns the Blood host, provider sessions and event log. The reference
checkout is never needed to run Tot. The [upstream MIT notice](../vendor/t3/LICENSE)
ships with Tot.

## What stays in the main conversation

T3's [notification mailbox](https://github.com/pingdotgg/t3code/blob/de9b0239937b0103e368d34dd16842b3f8b5687e/apps/server/src/orchestration-v2/NotificationMailbox.ts)
distinguishes messages, completion notices and undelivered steering.
Two proposals address the [extra request to fetch a result](https://github.com/pingdotgg/t3code/pull/65603)
and [following the right run after a follow-up](https://github.com/pingdotgg/t3code/pull/67711).
Tot already has a useful separation here. A [follow-up](../backend/blood/worker_followup.blood)
retains its command and source run. [Worker results](../backend/blood/worker_results.blood)
are checked against the owning chat and generation. [Durable notifications](../backend/blood/background_wakes.blood)
wait for the main reply to finish. A partial reply must never satisfy a
worker request. The changes below leave these delivery rules intact.

## A follow-up during an answer

Codex can start the next prompt in the same turn without completing the
previous answer. [T3's replay case](https://github.com/pingdotgg/t3code/pull/65704)
shows how to recognize that transition. Tot sends its existing message ID
as `clientUserMessageId` on a steer. Only an echo of a sent ID from the
same native thread and turn can close an unfinished answer. The host
preserves the partial text, marks it interrupted and ignores late fragments
for that item. A repeated echo cannot interrupt the next answer.

The recorded prompt can also resolve an outstanding delivery before the
RPC responds. For peers that send only the RPC response, the existing
turn ID check still applies. A response alone does not interrupt text.

## When Claude sends more than one result

[T3's Claude adapter](https://github.com/pingdotgg/t3code/blob/bb6439df0ee26056011461b015ae968bbb485045/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts)
distinguishes a task notification from an answer. Its [background command
fix](https://github.com/pingdotgg/t3code/pull/67849) also tracks work across
turns in a persistent SDK session. Tot starts a CLI process for each turn
and keeps project work in its own durable threads. Waiting for an arbitrary
second reply would leave ordinary turns open.

The [Blood transport](../backend/blood/claude_transport.blood) continues
reading only for a successful, empty, zero-turn result explicitly identified
as a task notification. It sends no extra prompt. An ordinary empty reply
still settles. Explicit aborts, provider failure reasons, rate limits and
overload take precedence over the outer success flag. The [offline CLI
peer](../backend/blood-fixtures/provider_sessions.blood) reproduces the
early notification and an overloaded response. The [host test](../backend/blood/provider_host_tests.blood)
checks that the actual reply arrives, resumptions send each prompt once,
and the overloaded response cannot become an assistant answer.

## Where work was repeated

* **Provider input.** Each text fragment triggered a transaction with a
  running node, message and turn item. Both text records repeated the
  entire growing reply. T3's [text buffering](https://github.com/pingdotgg/t3code/blob/de9b0239937b0103e368d34dd16842b3f8b5687e/apps/server/src/orchestration-v2/Adapters/ProviderTextDeltaCoalescer.ts)
  and [bounded commit batches](https://github.com/pingdotgg/t3code/blob/de9b0239937b0103e368d34dd16842b3f8b5687e/apps/server/src/orchestration-v2/ProviderCommitBatch.ts)
  reduce that work. Tot's [Blood implementation](../backend/blood/assistant_stream.blood)
  keeps one buffer per active provider turn. The first text of an item is
  written immediately. Subsequent appends flush on a 50 ms schedule, at 64
  fragments or at 32 KiB. A larger single fragment goes straight through.
  Codex, Claude, Antigravity, Grok, Pi and both OpenCode protocols share
  this path. Each adapter still checks its own session and turn identity.
* **Projection.** T3 [groups thread timestamp updates](https://github.com/pingdotgg/t3code/blob/de9b0239937b0103e368d34dd16842b3f8b5687e/apps/server/src/orchestration-v2/ProjectionStore.ts).
  [PR 67032](https://github.com/pingdotgg/t3code/pull/67032) separately
  proposes suppressing duplicate running nodes. Tot writes the node at
  first appearance and on status changes, reuses the decoded record, and
  skips repeated writes of the same thread timestamp. The event schema,
  stable transcript position and terminal provider text are unchanged.
* **Phone delivery.** T3 [keeps replacement events in sequence order](https://github.com/pingdotgg/t3code/blob/de9b0239937b0103e368d34dd16842b3f8b5687e/apps/server/src/orchestration-v2/ThreadLiveEventCoalescer.ts).
  A [live Tot batch](../backend/blood/conversation_socket_replay.blood)
  retains the latest streaming message and turn item at their original
  positions. A different identity in either family, user input, tool or
  terminal event ends the group. Reconnects replay every committed event
  through a fixed cursor or fall back to a bounded snapshot. A quiet
  [socket](../backend/blood/conversation_socket.blood) skips repeated reads
  only after authorization and only at a known, unchanged database version.
  Child-only commits and gaps in change tracking invalidate that version.

## Evidence and limits

The [offline Codex fixture](../backend/blood/codex_tests.blood) adds 256
numbered fragments between an initial Unicode fragment and a final streamed
suffix. The provider then replaces the entire answer. In a Linux development
run with Blood 0.0.22, counting the three event types for that one assistant
node gave the following results.

| Measurement | Before | With batching |
| --- | ---: | ---: |
| Stored events | 777 | 16 |
| Running and completed node events | 259 | 2 |
| Bytes of event payload JSON | 1,323,930 | 32,790 |

Counts vary with scheduling. This measures a buffered burst in an in-memory
database. It does not measure model latency, production CPU or physical disk
usage. The regression checks verify the initial and last streamed text,
the provider's replacement after replay, and the two node transitions.

A normal interrupt or pipe failure flushes pending text before settlement.
A hard process kill can lose the uncommitted fragment batch. Already
committed updates still read back with full text. [PR 66173](https://github.com/pingdotgg/t3code/pull/66173)
explores storing only suffixes and reports slower ingestion and replay in its
sample. Tot refers each update to one whole message, never to a chain of
earlier fragments.

## Repeated reply text in the event log

A streaming reply used to store its whole text twice per update. Once a reply
passes 512 bytes, [the log](../backend/blood/reply_log.blood) stores most
updates as event version 3: the same record with the repeated text left out.

| Field | Meaning |
| --- | --- |
| `logBase` | The stored text continues the whole message at this sequence. |
| `logFrom` | The text equals the message at this sequence. |
| `logLength` | Bytes of the whole text. |
| `logBytes` | Size of the whole record, used by the replay limits. |

* **Reading.** `read_events` and socket replay restore the original record.
  The reference must be an earlier update of the same message in the same
  thread, and the restored text must have the recorded length. Otherwise
  `read_events` fails and the socket sends a snapshot. Neither publishes
  shortened text. Code that needs streaming text must use these readers.
* **Writing.** A new whole message is stored once the text written since the
  last one matches the reply's size. Replacements, final answers, short
  replies and text containing NUL are always whole. The reference lives only
  with the open provider pipe, so a restart starts again from whole text.
  Before reusing a reference, the writer checks that the current reply still
  matches both the saved prefix and every byte appended since. A replacement
  of the same length starts a new reference if any of that text changed.
* **Older hosts.** They accept only version 2 thread events. Their socket
  sends a snapshot for a cursor before a version 3 event. Startup recovery
  closes an unfinished reply with whole records. No table or existing row
  changes.
