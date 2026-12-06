import assert from "node:assert/strict";
import { test } from "node:test";
import type { OrchestrationV2TurnItem } from "../backend/packages/contracts/src/orchestrationV2.ts";
import {
  isWorkerProgressItem, workerProgressDescription, workerProgressDetail,
} from "../backend/apps/server/src/orchestration-v2/workerProgress.ts";
import { workerActivityText } from "../backend/packages/shared/src/workerActivityText.ts";
import { readThreadWindow } from "../src/thread-window.ts";

const activity = (fields: object) => ({
  id: "item", threadId: "worker", status: "running", ...fields,
}) as OrchestrationV2TurnItem;
const visible = (item: OrchestrationV2TurnItem, visibility: "local" | "inherited" = "local") =>
  isWorkerProgressItem({ visibility, item });

test("only provider-exposed thought streams become worker activity, including historical Codex summaries", () => {
  const ref = { driver: "codex", nativeId: "item-1", strength: "strong" };
  const thought = (stream: "summary" | "content") => activity({
    id: "turn-item:provider:codex:native-item:" + encodeURIComponent(JSON.stringify(["turn-1", "item-1", stream, 0])),
    type: "reasoning", nativeItemRef: ref,
    text: "Check the result order.\nDo not reveal the API_TOKEN=fixture-value.",
  });
  const summary = thought("summary");
  assert.ok(visible(summary));
  assert.ok(!visible(summary, "inherited"));
  assert.ok(!visible(thought("content")));
  assert.equal(workerProgressDetail(thought("content")), undefined);
  assert.ok(!visible(activity({ type: "reasoning", text: "unclassified reasoning" })));
  assert.equal(workerProgressDescription(summary)?.context?.preview, "Check the result order.");
  assert.equal(workerProgressDetail(summary)?.text, "Check the result order.\nDo not reveal the API_TOKEN=[redacted]");
  const claude = activity({
    type: "reasoning", text: "Consider the missing fixture.",
    nativeItemRef: { driver: "claudeAgent", nativeId: "message-1:thinking:0", strength: "strong" },
  });
  assert.equal(workerProgressDescription(claude)?.title, "Thinking");
  assert.ok(!visible(activity({
    type: "assistant_message", text: "Legacy private promotion", nativeItemRef: claude.nativeItemRef,
  })));
  assert.ok(visible(activity({ type: "assistant_message", text: "Ordinary public commentary" })));
  assert.ok(!visible(activity({ type: "dynamic_tool", toolName: "mcp__tot__worker_t3_thread_send" })));
  assert.ok(!visible(activity({ type: "notification", projectUpdate: "coordination" })));
});

test("exact command details distinguish live, failed, silent, unavailable and hidden output", () => {
  const running = activity({ type: "command_execution", input: "/usr/bin/zsh -lc 'cargo test --locked'" });
  assert.equal(workerProgressDescription(running)?.context?.preview, "cargo test --locked");
  assert.deepEqual(workerProgressDetail(running), { label: "Output", state: "waiting", live: true });
  const long = "running 4 tests\n" + "output line\n".repeat(500) + "\x1b[31merror: assertion failed\x1b[0m\nTOKEN=fixture-sensitive";
  const failed = activity({ ...running, status: "failed", exitCode: 101, output: long });
  const detail = workerProgressDetail(failed)!;
  assert.equal(detail.state, "visible");
  assert.ok(detail.truncated && detail.redacted);
  assert.match(detail.text!, /error: assertion failed\nTOKEN=\[redacted\]$/);
  assert.doesNotMatch(detail.text!, /fixture-sensitive|\x1b/);
  assert.equal(workerProgressDetail(activity({ ...running, output: "", status: "completed" }))?.state, "empty");
  assert.equal(workerProgressDetail(activity({ ...running, status: "completed" }))?.state, "unavailable");
  assert.equal(workerProgressDetail(activity({ ...running, outputOmitted: true }))?.state, "hidden");
  assert.equal(workerProgressDetail(activity({
    ...running, input: "cat .env", output: "fixture-unstructured-secret",
  }))?.state, "hidden");
  assert.match(workerActivityText("ghp_part\nBearer synthetic\nhttps://user:pass@test.example/?key=hidden").text,
    /^\[redacted\]\nBearer \[redacted\]\nhttps:\/\/test\.example\/$/);
  const failure = activity({
    type: "error", status: "failed", failure: { message: "Provider timed out. Authorization: Bearer abc" },
  });
  assert.equal(workerProgressDetail(failure)?.text, "Provider timed out. Authorization: [redacted] [redacted]");
  const tool = activity({ type: "dynamic_tool", toolName: "mcp__example__lookup", input: { token: "private" } });
  assert.equal(workerProgressDescription(tool)?.context?.detail, "mcp__example__lookup");
  assert.equal(workerProgressDetail(tool)?.state, "hidden");
});

test("worker detail reads ask for one safe exact item and keep the first message window narrow", async () => {
  const calls: object[] = [];
  const client = {
    connection: () => ({ owner: "tot" }),
    call: (_: string, input: object) => {
      calls.push(input);
      return Promise.resolve({ items: [], hasMore: false });
    },
  } as unknown as Parameters<typeof readThreadWindow>[0];
  await readThreadWindow(client, "worker", { workerProgress: true, workerMessages: true, recent: true });
  await readThreadWindow(client, "worker", { itemId: "command", workerDetail: true });
  assert.deepEqual(calls, [
    { threadId: "worker", view: "worker-messages", limit: 8, runLimit: 1, maxCharsPerItem: 10000, recent: true },
    { threadId: "worker", view: "worker-progress", limit: 1, runLimit: 1, maxCharsPerItem: 10000,
      itemId: "command", workerDetail: true, textOffset: 0 },
  ]);
});
