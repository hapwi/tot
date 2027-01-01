import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "vite-plus";
import { nativeMessage, nativeProjection, nativeRun } from "./fixtures/native-projection.ts";

test("iPhone projects an ordered replay once and ignores replayed duplicates", async () => {
  const bundle = await build({
    configFile: false,
    logLevel: "error",
    build: {
      write: false,
      lib: {
        entry: new URL("../../Panels/thread.ts", import.meta.url).pathname,
        formats: ["iife"],
        name: "TotThread",
      },
    },
  });
  const result = Array.isArray(bundle) ? bundle[0] : bundle;
  assert.ok("output" in result);
  const { output } = result;
  const context: { TotThread?: {
    receiveBatch: (raw: string, thread: string, environment: string) => string | null;
    receiveHistory: (raw: string, cursor: string, environment: string) => string | null;
  } } = {};
  runInNewContext(output[0].code, context);
  const receive = (frames: unknown[]) => {
    const result = context.TotThread!.receiveBatch(JSON.stringify(frames), "thread", "env");
    return result === null ? null : JSON.parse(result);
  };
  const item = (sequence: number, ordinal: number, id: string, text: string) => ({
    kind: "event",
    sequence,
    event: {
      type: "turn-item.updated",
      threadId: "thread",
      payload: {
        type: "user_message", id, ordinal, threadId: "thread", runId: null,
        nodeId: null, status: "completed", text, messageId: id, inputIntent: "normal",
        updatedAt: "2026-12-04T00:00:00Z",
      },
    },
  });
  const rows = (window: { messages: { text: string }[] }) => window.messages.map(({ text }) => text);
  assert.deepEqual(rows(receive([
    { kind: "snapshot", snapshotSequence: 12, projection: nativeProjection() },
    item(13, 1, "first", "Already on screen"),
  ])), ["Already on screen"]);

  assert.deepEqual(rows(receive([
    item(18, 2, "second", "While away"),
    item(18, 2, "second", "Duplicate"),
    item(25, 3, "third", "Caught up"),
  ])), ["Already on screen", "While away", "Caught up"]);
  assert.equal(receive([item(25, 3, "third", "Duplicate")]), null);
  assert.deepEqual(rows(receive([item(26, 4, "fourth", "Live again")])),
    ["Already on screen", "While away", "Caught up", "Live again"]);

  const photos = [
    { id: "one", type: "image", name: "One.png", mimeType: "image/png", sizeBytes: 15 },
    { id: "two", type: "image", name: "Two.jpg", mimeType: "image/jpeg", sizeBytes: 16 },
  ];
  const sent = item(27, 5, "photos", "Two photos");
  const imageReply = item(28, 6, "image-reply", "");
  const attachmentFrames = [
    { ...sent, event: { ...sent.event, payload: { ...sent.event.payload, attachments: photos } } },
    { ...imageReply, event: { ...imageReply.event, payload: {
      ...imageReply.event.payload, type: "assistant_message", streaming: false, attachments: [photos[0]],
    } } },
  ];
  const readImages = (window: { messages: { text: string; photos: unknown[] }[] }) =>
    window.messages.slice(-2).map(({ text, photos }) => ({ text, photos }));
  const expected = [
    { text: "Two photos", photos: photos.map((photo) => ({ ...photo, url: "", threadAttachment: true })) },
    { text: "", photos: [{ ...photos[0], url: "", threadAttachment: true }] },
  ];
  assert.deepEqual(readImages(receive(attachmentFrames)), expected);
  assert.equal(receive(attachmentFrames), null, "replayed sends do not duplicate the caption or images");
  assert.deepEqual(readImages(receive([{
    kind: "snapshot", snapshotSequence: 29, projection: {
      ...nativeProjection(),
      visibleTurnItems: attachmentFrames.map(({ event }) => ({ sourceThreadId: "thread", item: event.payload })),
    },
  }])), expected);

  const startedAt = "2026-12-04T00:00:03Z";
  const partial = (sequence: number, text: string, streaming: boolean) => {
    const frame = item(sequence, 7, "partial", text);
    return { ...frame, event: { ...frame.event, payload: {
      ...frame.event.payload, type: "assistant_message", startedAt, streaming,
    } } };
  };
  assert.deepEqual(rows(receive([partial(30, "One", true)])), ["Two photos", "", "One"]);
  assert.deepEqual(rows(receive([
    partial(32, "One two", true),
    partial(31, "Old partial", true),
    partial(33, "One two three", false),
  ])), ["Two photos", "", "One two three"]);
  const replay = receive([{
    kind: "snapshot", snapshotSequence: 34, projection: {
      ...nativeProjection(),
      messages: [nativeMessage("partial", { role: "assistant", createdAt: "2026-12-04T00:00:00Z" })],
      visibleTurnItems: [{ sourceThreadId: "thread", item: partial(33, "One two three", false).event.payload }],
    },
  }]);
  assert.deepEqual(replay.messages.map(({ text, created_at }: { text: string; created_at: string }) =>
    ({ text, created_at })), [{ text: "One two three", created_at: startedAt }]);

  const visible = (position: number, text = `Message ${position}`) => ({
    position, sourceThreadId: "thread", sourceItemId: `message-${position}`,
    item: item(0, position, `message-${position}`, text).event.payload,
  });
  const snapshot = (snapshotSequence: number, start: number, end: number, historyCursor: string) => ({
    kind: "snapshot", snapshotSequence, hasMoreHistory: true, historyCursor,
    turnItemsOmitLocalVisible: true,
    projection: {
      ...nativeProjection(),
      visibleTurnItems: Array.from({ length: end - start + 1 }, (_, index) => visible(start + index)),
    },
  });
  const page = (cursor: string, start: number, end: number, nextCursor: string | null) => {
    const json = context.TotThread!.receiveHistory(JSON.stringify({
      items: Array.from({ length: end - start + 1 }, (_, index) => visible(start + index)),
      nextCursor, hasMoreHistory: nextCursor !== null,
    }), cursor, "env");
    return json === null ? null : JSON.parse(json);
  };
  const range = (start: number, end: number) =>
    Array.from({ length: end - start + 1 }, (_, index) => `Message ${start + index}`);
  assert.deepEqual(rows(receive([snapshot(500, 481, 500, "before-481")])), range(481, 500));
  assert.deepEqual(rows(page("before-481", 461, 480, "before-461")), range(461, 500));
  const caughtUp = snapshot(510, 491, 510, "before-491");
  caughtUp.projection.visibleTurnItems[0] = visible(491, "Updated message 491");
  const overlapping = receive([caughtUp]);
  assert.equal(overlapping.historyCursor, "before-461");
  assert.deepEqual(rows(overlapping), [...range(461, 490), "Updated message 491", ...range(492, 510)]);
  assert.deepEqual(rows(page("before-461", 441, 460, "before-441")),
    [...range(441, 490), "Updated message 491", ...range(492, 510)]);
  const disjoint = receive([snapshot(560, 541, 560, "before-541")]);
  assert.equal(disjoint.historyCursor, "before-541");
  assert.deepEqual(rows(page("before-541", 511, 540, "before-511")), range(511, 560));
  assert.deepEqual(rows(page("before-511", 481, 510, "before-481")), range(481, 560));
  const reset = receive([snapshot(540, 521, 540, "reset")]);
  assert.equal(reset.historyCursor, "reset");
  assert.deepEqual(rows(reset), range(521, 540));

  const relay = '[T3 Code: the agent in T3 thread "bot-thread" sent this message, not the user.]\n\nReady for review';
  const attributed = receive([{
    kind: "snapshot", snapshotSequence: 541, projection: {
      ...nativeProjection(),
      messages: [
        nativeMessage("agent-handoff", { role: "user", createdBy: "agent", creationSource: "mcp", senderThreadId: "bot-thread" }),
        nativeMessage("human-literal", { role: "user", createdBy: "user", creationSource: "mobile" }),
        nativeMessage("system-note", { role: "user", createdBy: "system", creationSource: "server" }),
      ],
      visibleTurnItems: [
        { sourceThreadId: "thread", item: { ...item(0, 1, "agent-handoff", relay).event.payload, createdBy: "agent", creationSource: "mcp" } },
        { sourceThreadId: "thread", item: { ...item(0, 2, "human-literal", relay).event.payload, createdBy: "user", creationSource: "mobile" } },
        { sourceThreadId: "thread", item: { ...item(0, 3, "system-note", "Hidden system prompt").event.payload, createdBy: "system", creationSource: "server" } },
      ],
    },
  }]);
  assert.deepEqual(
    attributed.messages.map((m: { id: string; role: string; text: string; createdBy?: string; senderThreadId?: string }) => ({
      id: m.id, role: m.role, text: m.text, createdBy: m.createdBy, senderThreadId: m.senderThreadId,
    })),
    [
      { id: "agent-handoff", role: "agent", text: "Ready for review", createdBy: "agent", senderThreadId: "bot-thread" },
      { id: "human-literal", role: "user", text: relay, createdBy: undefined, senderThreadId: undefined },
    ],
  );

  const streamSnapshot = {
    kind: "snapshot", snapshotSequence: 0, hasMoreHistory: true, historyCursor: "older",
    latestLocalTurnOrdinal: 6, projection: nativeProjection(),
  };
  const stream = (sequence: number, text: string, ordinal = 7) => {
    const frame = partial(sequence, text, true);
    return { ...frame, event: { ...frame.event, payload: {
      ...frame.event.payload, ordinal, runId: "run", nodeId: "node", status: "running",
    } } };
  };
  const pair = (sequence: number, text: string) => [
    { kind: "event", sequence, event: {
      type: "message.updated", threadId: "thread",
      payload: { ...nativeMessage("partial", { role: "assistant" }), runId: "run", nodeId: "node", streaming: true, text },
    } },
    stream(sequence + 1, text),
  ];
  const streamReplay = [
    ...pair(1, "A"), ...pair(3, "AB"), stream(6, "ABC"),
    stream(6, "duplicate"), stream(5, "stale"), item(7, 8, "next", "Next"),
  ];
  receive([streamSnapshot]);
  let sequential;
  for (const frame of streamReplay) sequential = receive([frame]) ?? sequential;
  assert.deepEqual(rows(sequential), ["ABC", "Next"]);
  assert.deepEqual(receive([streamSnapshot, ...streamReplay]), sequential);
  assert.equal(receive(streamReplay), null);
  assert.deepEqual(rows(receive([streamSnapshot, stream(1, "old", 5), stream(2, "still old", 5)])), []);
  assert.deepEqual(rows(receive([
    streamSnapshot, ...pair(1, "A"), ...pair(3, "AB"),
    { kind: "event", sequence: 5, event: {
      type: "run.updated", threadId: "thread", payload: nativeRun("run", "thread", "rolled_back"),
    } },
    stream(6, "hidden"), stream(7, "still hidden"),
  ])), []);
});
