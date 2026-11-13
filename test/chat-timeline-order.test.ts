import test from "node:test";
import assert from "node:assert/strict";
import { mergeOptimisticMessages } from "../web/src/lib/chat/timeline-order.ts";
import { chatMessageCommand, type PendingMessage } from "../web/src/lib/chat/session.ts";
import type { Projection } from "../web/src/lib/chat/projection.ts";
import { nativeMessage, nativeThread } from "./fixtures/native-projection.ts";

const at = (second: number) => `2026-10-28T00:00:0${second}Z`;
function pending(id: string, second: number): PendingMessage {
  return {
    command: {
      ...chatMessageCommand({ thread: nativeThread("thread"), text: id, attachments: [] }),
      messageId: id,
    },
    phase: "accepted",
    submittedAt: at(second),
  };
}
function row(
  id: string,
  second: number,
  type = "user_message",
): Projection["visibleTurnItems"][number] {
  return {
    position: second,
    visibility: "local",
    sourceThreadId: "thread",
    sourceItemId: id,
    item: { id, threadId: "thread", messageId: id, type, startedAt: at(second) },
  } as Projection["visibleTurnItems"][number];
}
const ids = (rows: ReturnType<typeof mergeOptimisticMessages>) =>
  rows.map((row) => ("item" in row ? row.sourceItemId : row.command.messageId));

test("two sends stay ahead of a reply arriving before either timeline echo", () => {
  assert.deepEqual(
    ids(
      mergeOptimisticMessages(
        [row("history", 0), row("reply", 4, "assistant_message")],
        [pending("first", 1), pending("second", 2)],
        [],
      ),
    ),
    ["history", "first", "second", "reply"],
  );
});

test("the first echo does not put the reply above the second send", () => {
  assert.deepEqual(
    ids(
      mergeOptimisticMessages(
        [row("first", 1), row("reply", 4, "assistant_message")],
        [pending("first", 1), pending("second", 2)],
        [],
      ),
    ),
    ["first", "second", "reply"],
  );
});

test("use server acceptance time when the message exists before its timeline entry", () => {
  assert.deepEqual(
    ids(
      mergeOptimisticMessages(
        [row("first", 1), row("reply", 4, "assistant_message")],
        [pending("second", 9)],
        [nativeMessage("second", { createdAt: at(2) })],
      ),
    ),
    ["first", "second", "reply"],
  );
});

test("a follow-up after an existing reply stays below it, and its echo keeps one row", () => {
  const items = [row("first", 1), row("reply", 2, "assistant_message")];
  assert.deepEqual(ids(mergeOptimisticMessages(items, [pending("second", 3)], [])), [
    "first",
    "reply",
    "second",
  ]);
  assert.deepEqual(
    ids(mergeOptimisticMessages([...items, row("second", 3)], [pending("second", 3)], [])),
    ["first", "reply", "second"],
  );
});
