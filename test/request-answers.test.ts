import { test } from "node:test";
import assert from "node:assert/strict";
import { answerInput } from "../src/http-input.ts";
import { chatAnswers } from "../src/chat/coordinator.ts";
import { Coordinators } from "../src/chat/coordinators.ts";
import type { SavedChatRequest } from "../src/chat/contracts.ts";

const questions = [
  { id: "scope", header: "Scope", question: "Which scope?", options: [], multiSelect: false },
  { id: "checks", header: "Checks", question: "Which checks?", options: [], multiSelect: true },
];
const request = (capability: string) =>
  ({
    id: "request",
    kind: "user_input",
    status: "pending",
    sessionId: "session",
    threadId: "thread",
    responseCapability: { type: capability },
    questions,
  }) as unknown as SavedChatRequest;

test("answer input accepts the legacy nested shape and Orchestrator's per-question values", () => {
  const legacy = answerInput({ key: "k", answers: { scope: { answers: ["Narrow"] } } });
  assert.deepEqual(legacy.answers, { scope: { answers: ["Narrow"] } });
  const flat = answerInput({
    key: "k",
    schemaHash: "h",
    answers: { scope: "Narrow", checks: ["a"] },
  });
  assert.deepEqual(flat.answers, { scope: "Narrow", checks: ["a"] });
  assert.equal(flat.schemaHash, "h");
  assert.throws(() => answerInput({ key: "k", answers: { scope: 4 } }), /Invalid provider answers/);
  assert.throws(() => answerInput({ key: "k", answers: { scope: ["a", 1] } }), /Invalid/);
  assert.throws(() => answerInput({ key: "k", schemaHash: 4 }), /Invalid schemaHash/);
});

test("Tot Chat answers become per-question strings, with lists only for provider multi-select", () => {
  const sent = { scope: { answers: ["Narrow"] }, checks: { answers: ["Unit", "UI"] } };
  assert.deepEqual(chatAnswers(request("provider"), sent), {
    scope: "Narrow",
    checks: ["Unit", "UI"],
  });
  // Message-capability replies are text; Orchestrator rejects anything but a string.
  assert.deepEqual(chatAnswers(request("message"), sent), { scope: "Narrow", checks: "Unit\nUI" });
  assert.deepEqual(chatAnswers(request("provider"), { scope: "  kept  " }), { scope: "  kept  " });
  assert.throws(() => chatAnswers(request("provider"), { other: "x" }), /questions changed/);
});

test("the request key, not the client, selects the answering owner and its wire shape", async () => {
  const saved = new Map<string, unknown>([["chat-request:chat-key", { id: "chat-key" }]]);
  const calls: [string, unknown][] = [];
  const owners = new Coordinators(
    { get: (key: string) => saved.get(key) } as never,
    { answer: (input: unknown) => (calls.push(["native", input]), { ok: true }) } as never,
    { answer: (input: unknown) => (calls.push(["chat", input]), { ok: true }) } as never,
  );
  const flat = answerInput({ key: "native-key", schemaHash: "h", answers: { scope: "Narrow" } });
  await owners.answer(flat);
  await owners.answer(
    answerInput({ key: "chat-key", answers: { scope: { answers: ["Narrow"] } } }),
  );
  await owners.answer(answerInput({ key: "native-key", decision: "decline" }));
  assert.deepEqual(calls, [
    [
      "native",
      { key: "native-key", decision: undefined, answers: { scope: { answers: ["Narrow"] } } },
    ],
    [
      "chat",
      {
        key: "chat-key",
        decision: undefined,
        schemaHash: undefined,
        answers: { scope: { answers: ["Narrow"] } },
      },
    ],
    ["native", { key: "native-key", decision: "decline" }],
  ]);
});
