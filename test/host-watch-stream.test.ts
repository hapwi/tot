import test from "node:test";
import assert from "node:assert/strict";
import { checkedWatchEvent, WatchSnapshotBuffer, readHostWatch } from "../src/host-watch-stream.ts";
import type { FleetWatchEvent, FleetWatchThread } from "../src/shared/host-links.ts";

const environmentId = "peer";
const thread: FleetWatchThread = {
  id: "thread",
  projectId: "project",
  title: "Worker",
  latestRunId: "run",
  status: "completed",
  pendingRuntimeRequest: null,
  latestVisibleMessage: {
    id: "reply",
    role: "assistant",
    text: "Result 🦊",
    updatedAt: "2026-11-09T00:00:00Z",
  },
  lastError: null,
};
const start: FleetWatchEvent = { kind: "snapshot-start", environmentId, sequence: 10 };
const part: FleetWatchEvent = {
  kind: "snapshot-part",
  environmentId,
  sequence: 10,
  archived: false,
  threads: [thread],
};
const end: FleetWatchEvent = { kind: "snapshot-end", environmentId, sequence: 10 };

test("watch frames require exact identity, bounded chunks and valid thread observations", () => {
  assert.deepEqual(checkedWatchEvent(part, environmentId), part);
  assert.throws(() => checkedWatchEvent(part, "another"), /identity or cursor/);
  assert.throws(
    () => checkedWatchEvent({ ...part, sequence: -1 }, environmentId),
    /identity or cursor/,
  );
  assert.throws(
    () => checkedWatchEvent({ ...part, threads: Array(51).fill(thread) }, environmentId),
    /invalid watch frame/,
  );
  assert.throws(
    () =>
      checkedWatchEvent({ ...part, threads: [{ ...thread, status: "made-up" }] }, environmentId),
    /invalid watch frame/,
  );
});

test("snapshot chunks do not commit until the matching end and cannot interleave or repeat threads", () => {
  const buffer = new WatchSnapshotBuffer();
  assert.equal(buffer.accept(start), null);
  assert.equal(buffer.accept(part), null);
  assert.throws(
    () => buffer.accept({ kind: "cursor", environmentId, sequence: 11 }),
    /interrupted/,
  );
  assert.deepEqual(buffer.accept(end), {
    snapshotSequence: 10,
    threads: [thread],
    archivedThreads: [],
  });
  assert.throws(() => buffer.accept(end), /incomplete/);
  buffer.accept(start);
  buffer.accept(part);
  assert.throws(() => buffer.accept(part), /invalid or too large/);
});

test("watch transport handles split frames and UTF-8 without touching a chat connection", async () => {
  const bytes = new TextEncoder().encode(
    [start, part, end].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
  );
  const response = new Response(
    new ReadableStream({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 7)
          controller.enqueue(bytes.slice(offset, offset + 7));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
  const frames: FleetWatchEvent[] = [];
  let closed!: (reason: string) => void;
  const finished = new Promise<string>((resolve) => {
    closed = resolve;
  });
  const stream = readHostWatch(
    async () => response,
    environmentId,
    () => {},
    (event) => frames.push(event),
    closed,
  );
  assert.match(await finished, /disconnected/);
  stream.close();
  assert.deepEqual(frames, [start, part, end]);
});

test("oversized or wrong-environment watch frames terminate only their own transport", async () => {
  for (const data of [
    "data: " + "x".repeat(262145),
    `data: ${JSON.stringify({ ...start, environmentId: "replacement" })}\n\n`,
  ]) {
    let closed!: (reason: string) => void;
    const finished = new Promise<string>((resolve) => {
      closed = resolve;
    });
    const stream = readHostWatch(
      async () => new Response(data, { headers: { "content-type": "text/event-stream" } }),
      environmentId,
      () => {},
      () => assert.fail("invalid frames must not reach the watcher"),
      closed,
    );
    assert.match(await finished, /exceeded|identity or cursor/);
    stream.close();
  }
});
