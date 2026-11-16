import test from "node:test";
import assert from "node:assert/strict";
import { resultStacks } from "../web/src/lib/chat/result-stacks.ts";

const fact = (key: string) => ({
  key,
  kind: "message",
  row: {
    item: { type: "assistant_message", messageId: `tot-fact:${key.repeat(40).slice(0, 40)}` },
  },
});
const reply = (key: string) => ({
  key,
  kind: "message",
  row: { item: { type: "assistant_message", messageId: key } },
});

test("back-to-back worker results join into one stack; a reply between them separates them", () => {
  const rows = [fact("a"), fact("b"), fact("c"), reply("tot"), fact("d")];
  assert.deepEqual(
    [...resultStacks(rows)],
    [
      ["a", { above: false, below: true, size: 3 }],
      ["b", { above: true, below: true }],
      ["c", { above: true, below: false }],
    ],
  );
});

test("a lone result and ordinary messages stay unstacked", () => {
  assert.deepEqual(
    [...resultStacks([reply("x"), fact("a"), { key: "notice", kind: "activity" }])],
    [],
  );
});
