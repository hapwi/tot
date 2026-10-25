import test from "node:test";
import assert from "node:assert/strict";
import { chatNeedsInput, blocksChatRun } from "../src/chat/request-state.ts";
import { nativeMessage, nativeProjection } from "./fixtures/native-projection.ts";
import type { ChatRuntimeRequest } from "../src/chat/contracts.ts";

const question: ChatRuntimeRequest = {
  id: "old-question",
  nodeId: "node",
  providerTurnId: "turn",
  nativeRequestRef: null,
  kind: "user_input",
  status: "pending",
  responseCapability: { type: "message" },
  createdAt: "2026-10-25T02:16:00Z",
  resolvedAt: null,
};

test("an old nonblocking question does not keep Needs you active after a newer user message", () => {
  const projection = nativeProjection({
    runtimeRequests: [question],
    messages: [
      nativeMessage("new", { role: "user", createdBy: "user", createdAt: "2026-10-25T14:10:00Z" }),
    ],
  });
  assert.equal(blocksChatRun(question), false);
  assert.equal(chatNeedsInput(projection), false);
  assert.equal(
    projection.runtimeRequests[0].status,
    "pending",
    "attention changes do not answer or discard a question",
  );
});

test("the current unanswered question still needs input; background control messages do not clear it", () => {
  const projection = nativeProjection({
    runtimeRequests: [question],
    messages: [
      nativeMessage("original", {
        role: "user",
        createdBy: "user",
        createdAt: "2026-10-25T02:15:00Z",
      }),
      nativeMessage("worker-control", {
        role: "user",
        createdBy: "agent",
        createdAt: "2026-10-25T14:10:00Z",
      }),
    ],
  });
  assert.equal(chatNeedsInput(projection), true);
  assert.equal(
    chatNeedsInput(projection, "sending-new-message"),
    false,
    "local send feedback precedes the streamed message row",
  );
});

test("new messages never bypass a live approval or resolve a real blocking question", () => {
  for (const kind of ["permission", "user_input"] as const) {
    const request = {
      ...question,
      kind,
      responseCapability: { type: "live" as const, providerSessionId: "provider-session" },
    };
    assert.equal(blocksChatRun(request), true);
    const projection = nativeProjection({
      runtimeRequests: [request],
      messages: [
        nativeMessage("new", {
          role: "user",
          createdBy: "user",
          createdAt: "2026-10-25T14:10:00Z",
        }),
      ],
    });
    assert.equal(chatNeedsInput(projection, "another-new-message"), true);
  }
});

test("resolved requests and an empty projection never show a wait", () => {
  assert.equal(chatNeedsInput(null), false);
  assert.equal(
    chatNeedsInput(nativeProjection({ runtimeRequests: [{ ...question, status: "resolved" }] })),
    false,
  );
});
