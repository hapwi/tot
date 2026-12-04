import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { rolldown } from "rolldown";
import { nativeProjection } from "./fixtures/native-projection.ts";

test("iPhone projects an ordered replay once and ignores replayed duplicates", async () => {
  const bundle = await rolldown({
    input: new URL("../apps/native/Panels/thread.ts", import.meta.url).pathname,
  });
  try {
    const { output } = await bundle.generate({ format: "iife", name: "TotThread" });
    const context: { TotThread?: { receiveBatch: (raw: string, thread: string, environment: string) => string | null } } = {};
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
  } finally {
    await bundle.close();
  }
});
