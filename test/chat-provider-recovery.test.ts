import test from "node:test";
import assert from "node:assert/strict";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import type { ChatTurnItem } from "../src/chat/contracts.ts";

const failure = {
  class: "transport_error",
  message: "stream disconnected before completion",
  code: "responseStreamDisconnected",
  retryable: true,
};
const retry = { attempt: 1, maxAttempts: 5, retryDelayMs: null };
function fixture(t: test.TestContext) {
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  t.mock.method(chat, "requireSession", () => ({ threadId: "thread" }) as never);
  t.mock.method(chat, "owns", (work: Parameters<typeof chat.owns>[0]) => work?.id === "work");
  store.put("work", {
    id: "work",
    project_id: "project",
    coordinator_id: "tot",
    request: "Fix",
    prompt: "",
    status: "running",
    run_id: "run",
    created_at: "2026-11-02",
    updated_at: "2026-11-02",
  });
  const receive = (status: string, changes = {}) =>
    chat.receiveActivity(
      {
        id: "retry",
        type: "error",
        threadId: "thread",
        runId: "run",
        status,
        failure,
        retry,
        ...changes,
      } as unknown as ChatTurnItem,
      1,
    );
  return { store, chat, receive };
}

test("provider retries and recovery never become work failures, including replay", (t) => {
  const { chat, receive } = fixture(t);
  receive("running");
  assert.equal(chat.work("work").error, null);
  receive("completed");
  receive("completed");
  assert.equal(chat.work("work").error, null);
  assert.equal(chat.work("work").status, "running", "recovery is not run completion");
});

test("recovery removes only its own stale error and retains real terminal failure", (t) => {
  const { chat, receive } = fixture(t);
  chat.update("work", { error: failure.message });
  receive("completed");
  assert.equal(chat.work("work").error, null);
  chat.update("work", { error: "Another failure" });
  receive("completed");
  assert.equal(chat.work("work").error, "Another failure");
  receive("failed");
  assert.equal(chat.work("work").error, failure.message);
});

test("stopped retries do not become failures or affect a different run", (t) => {
  const { chat, receive } = fixture(t);
  receive("interrupted");
  receive("cancelled");
  receive("failed", { runId: "another-run" });
  assert.equal(chat.work("work").error, null);
  receive("failed", { retry: undefined });
  assert.equal(chat.work("work").error, failure.message);
});

test("a recovered historical retry cannot clear a failed run or arm a budget wait", (t) => {
  const { chat, receive } = fixture(t);
  const budget = t.mock.method(chat, "recordBudget", () => {});
  chat.update("work", { error: failure.message, status: "failed" });
  receive("completed");
  assert.equal(chat.work("work").error, failure.message);
  receive("running", { failure: { ...failure, class: "usage_limit" } });
  assert.equal(budget.mock.callCount(), 0);
  receive("failed", { failure: { ...failure, class: "usage_limit" } });
  assert.equal(budget.mock.callCount(), 1);
});
