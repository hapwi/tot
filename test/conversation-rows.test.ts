import test from "node:test";
import assert from "node:assert/strict";
import { buildRows } from "../web/src/lib/chat/conversation-rows.ts";
import type { ChatMessage } from "../web/src/lib/api.ts";

// The recorded 2026-11-19 steer: Codex dropped the in-flight café reply when "Hi" arrived mid-run and
// resampled a full answer in the same run. Tot stored the café row only after the bookstore row.
const run = "run:thread:tot-chat:ordinal:3026";
const request: ChatMessage = {
  id: "request",
  role: "user",
  text: "Send me three paragraphs about random",
  work_id: "request",
  created_at: "2026-11-19T10:40:17.255Z",
};
const cafe: ChatMessage = {
  id: "reply:cafe",
  role: "assistant",
  text: "A small café opened at the end of a quiet street. Every morning, its owner set a bowl",
  work_id: "request",
  run_id: run,
  created_at: "2026-11-19T10:40:20.001Z",
};
const hi: ChatMessage = {
  id: "hi",
  role: "user",
  text: "Hi",
  work_id: "hi",
  created_at: "2026-11-19T10:40:20.272Z",
};
const bookstore: ChatMessage = {
  id: "reply:bookstore",
  role: "assistant",
  text: "A small bookstore sat at the end of a quiet street.",
  work_id: "request",
  run_id: run,
  created_at: "2026-11-19T10:40:23.241Z",
};

const visible = (messages: ChatMessage[]) =>
  buildRows(messages, []).flatMap((row) =>
    row.kind === "message"
      ? [{ ids: row.updateIds ?? [row.messageId], showRequest: row.showRequest }]
      : [],
  );
const expected = [
  { ids: ["request"], showRequest: false },
  { ids: ["reply:cafe"], showRequest: false },
  { ids: ["hi"], showRequest: false },
  { ids: ["reply:bookstore"], showRequest: true },
];

test("a mid-run steer splits the run's replies in server order, live and after reload", () => {
  // Live window: the steer was appended on send, the late-durable café row after the bookstore.
  assert.deepEqual(visible([request, hi, bookstore, cafe]), expected);
  // Snapshot window: created_at order.
  assert.deepEqual(visible([request, cafe, hi, bookstore]), expected);
  // Before the café became durable it streamed as a live reply appended to the list.
  assert.deepEqual(visible([request, hi, cafe]), expected.slice(0, 3));
});

test("replies from different runs keep one response group across later user messages", () => {
  const later: ChatMessage = { ...hi, id: "later", work_id: "later" };
  const workerReturn: ChatMessage = {
    ...bookstore,
    id: "reply:worker",
    run_id: "run:later",
    created_at: "2026-11-19T10:41:00.000Z",
  };
  assert.deepEqual(
    visible([request, cafe, later, workerReturn]).map((row) => row.ids),
    [["request"], ["reply:cafe", "reply:worker"], ["later"]],
  );
});
