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

test("only provider-exposed thought streams become worker activity, including historical Codex and ACP rows", () => {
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
  assert.equal(workerProgressDetail(summary)?.label, "Reasoning summary");
  assert.equal(workerProgressDetail(summary)?.text, "Check the result order.\nDo not reveal the API_TOKEN=[redacted]");
  const claude = activity({
    type: "reasoning", text: "Consider the missing fixture.",
    nativeItemRef: { driver: "claudeAgent", nativeId: "message-1:thinking:0", strength: "strong" },
  });
  assert.equal(workerProgressDescription(claude)?.title, "Thinking");
  const historicalAcp = activity({
    type: "reasoning", text: "\nCompare desktop and iOS activity feeds.",
    nativeItemRef: { driver: "antigravity", nativeId: "session:turn:1:reasoning:4", strength: "strong" },
  });
  assert.ok(visible(historicalAcp));
  assert.equal(workerProgressDescription(historicalAcp)?.context?.preview, "Compare desktop and iOS activity feeds.");
  assert.ok(!visible(activity({
    type: "assistant_message", text: "Legacy private promotion", nativeItemRef: claude.nativeItemRef,
  })));
  assert.ok(visible(activity({ type: "assistant_message", text: "Ordinary public commentary" })));
  assert.ok(!visible(activity({ type: "dynamic_tool", toolName: "mcp__tot__worker_t3_thread_send" })));
  assert.ok(!visible(activity({ type: "dynamic_tool", toolName: "Run mcp_tot_worker_t3_thread_send" })));
  assert.ok(!visible(activity({ type: "notification", projectUpdate: "coordination" })));
});

test("command and tool details show safe full input and output while hiding secrets and sensitive files", () => {
  const running = activity({ type: "command_execution", input: "/usr/bin/zsh -lc 'cargo test --locked'" });
  assert.equal(workerProgressDescription(running)?.context?.preview, "cargo test --locked");
  assert.deepEqual(workerProgressDetail(running), {
    inputLabel: "Command", input: "cargo test --locked",
    label: "Output", state: "waiting", live: true,
  });

  const multiline = activity({
    type: "command_execution", status: "completed", exitCode: 0,
    input: "git show 40ca853a6 --stat && git show -s --format=%B 40ca853a6\ngit status -sb",
    output: "commit 40ca853a6\n## main",
  });
  assert.equal(
    workerProgressDescription(multiline)?.context?.preview,
    "git show 40ca853a6 --stat && git show -s --format=%B 40ca853a6; git status -sb",
  );
  assert.deepEqual(workerProgressDetail(multiline), {
    inputLabel: "Command",
    input: "git show 40ca853a6 --stat && git show -s --format=%B 40ca853a6\ngit status -sb",
    label: "Output", state: "visible", text: "commit 40ca853a6\n## main", truncated: false, redacted: false,
  });

  const long = "running 4 tests\n" + "output line\n".repeat(900) + "\x1b[31merror: assertion failed\x1b[0m\nTOKEN=fixture-sensitive";
  const failed = activity({ ...running, status: "failed", exitCode: 101, output: long });
  const detail = workerProgressDetail(failed)!;
  assert.equal(detail.state, "visible");
  assert.ok(detail.truncated && detail.redacted);
  assert.match(detail.text!, /error: assertion failed\nTOKEN=\[redacted\]$/);
  assert.ok(!detail.text!.includes("fixture-sensitive") && !detail.text!.includes("\u001b"));
  assert.equal(workerProgressDetail(activity({ ...running, output: "", status: "completed" }))?.state, "empty");
  assert.equal(workerProgressDetail(activity({ ...running, status: "completed" }))?.state, "unavailable");
  assert.equal(workerProgressDetail(activity({ ...running, outputOmitted: true }))?.state, "hidden");
  assert.equal(workerProgressDetail(activity({
    ...running, input: "cat .env", output: "fixture-unstructured-secret",
  }))?.state, "hidden");
  assert.equal(workerProgressDetail(activity({
    ...running, input: "printenv", output: "UNSTRUCTURED_VALUE",
  }))?.state, "hidden");
  assert.equal(workerProgressDetail(activity({
    ...running, input: "cat .env.example", output: "EXAMPLE_PORT=3000", status: "completed",
  }))?.state, "visible");
  assert.match(workerActivityText("ghp_part\nBearer synthetic\nhttps://user:pass@test.example/?key=hidden").text,
    /^\[redacted\]\nBearer \[redacted\]\nhttps:\/\/test\.example\/$/);

  const failure = activity({
    type: "error", status: "failed", failure: { message: "Provider timed out. Authorization: Bearer abc" },
  });
  assert.equal(workerProgressDetail(failure)?.text, "Provider timed out. Authorization: [redacted] [redacted]");

  const tool = activity({
    type: "dynamic_tool", status: "completed", toolName: "mcp__example__lookup",
    input: { query: "worker activity", token: "fixture-private" },
    output: { matches: ["workerProgress.ts"], apiKey: "fixture-secret-out" },
  });
  assert.equal(workerProgressDescription(tool)?.context?.detail, "mcp__example__lookup");
  assert.equal(workerProgressDescription(tool)?.context?.preview, "worker activity");
  const toolDetail = workerProgressDetail(tool)!;
  assert.equal(toolDetail.state, "visible");
  assert.equal(toolDetail.inputLabel, "Input");
  assert.equal(toolDetail.inputRedacted, true);
  assert.match(toolDetail.input!, /"token": \[redacted\]/);
  assert.doesNotMatch(toolDetail.input!, /fixture-private/);
  assert.equal(toolDetail.redacted, true);
  assert.match(toolDetail.text!, /workerProgress\.ts/);
  assert.doesNotMatch(toolDetail.text!, /fixture-secret-out/);

  const envRead = activity({
    type: "dynamic_tool", status: "completed", toolName: "Read",
    input: { file_path: "/workspace/.env.local" },
    output: "RAW_UNSTRUCTURED_SECRET",
  });
  assert.equal(workerProgressDetail(envRead)?.state, "hidden");
  assert.equal(workerProgressDetail(envRead)?.input, undefined);

  const fileEdit = activity({
    type: "file_change", status: "completed",
    fileName: "/workspace/src/worker.ts", additions: 2, deletions: 1,
    diffStr: "@@ -1 +1,2 @@\n-old\n+new\n+TOKEN=fixture-secret",
  });
  const editDetail = workerProgressDetail(fileEdit)!;
  assert.equal(editDetail.label, "Diff");
  assert.equal(editDetail.inputLabel, "Files");
  assert.equal(editDetail.input, "src/worker.ts");
  assert.match(editDetail.text!, /\+TOKEN=\[redacted\]/);
  assert.doesNotMatch(editDetail.text!, /fixture-secret/);

  const sensitiveRename = activity({
    ...fileEdit,
    changes: [
      ...Array.from({ length: 20 }, (_, index) => ({ operation: "add", path: `src/${index}.ts` })),
      { operation: "update", oldPath: "/workspace/.env.local", path: "notes.txt" },
    ],
    diffStr: "+RAW_UNSTRUCTURED_SECRET",
  });
  assert.deepEqual(workerProgressDetail(sensitiveRename), { label: "Diff", state: "hidden" });

  const webSearch = activity({
    type: "web_search", status: "completed",
    patterns: ["tot worker activity"],
    results: [{ title: "Tot Docs", url: "https://example.com/docs?token=fixture-url-secret", snippet: "Activity feed" }],
  });
  assert.equal(workerProgressDescription(webSearch)?.context?.preview, "tot worker activity");
  const webDetail = workerProgressDetail(webSearch)!;
  assert.equal(webDetail.inputLabel, "Query");
  assert.equal(webDetail.input, "tot worker activity");
  assert.match(webDetail.text!, /https:\/\/example\.com\/docs/);
  assert.doesNotMatch(webDetail.text!, /fixture-url-secret/);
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
