import test from "node:test";
import assert from "node:assert/strict";
import { outcomeHosts } from "../web/src/lib/chat/outcome-hosts.ts";

const message = (key: string, messageId: string, runId: string | null = null) => ({
  key,
  kind: "message",
  row: { item: { type: "assistant_message", messageId, runId } },
});

test("runless worker results host their exact task without waiting for a coordinator reply", () => {
  const rows = [
    message("tot-result", "fact-tot"),
    message("app-result", "fact-app"),
    message("reply", "model-reply", "shared-run"),
  ];
  const tasks = [
    { id: "tot", chatMessages: ["fact-tot"], chatRuns: ["shared-run"] },
    { id: "app", chatMessages: ["fact-app"], chatRuns: ["shared-run"] },
  ];
  assert.deepEqual(
    [...outcomeHosts(rows, tasks)],
    [
      ["tot-result", ["tot"]],
      ["app-result", ["app"]],
    ],
  );
});

test("bounded history falls back to a matching reply without duplicating the task", () => {
  const tasks = [{ id: "tot", chatMessages: ["earlier-fact"], chatRuns: ["tot-run"] }];
  const rows = [
    message("first", "first", "tot-run"),
    message("last", "last", "tot-run"),
    message("foreign", "foreign", "app-run"),
  ];
  assert.deepEqual([...outcomeHosts(rows, tasks)], [["last", ["tot"]]]);
  assert.deepEqual([...outcomeHosts([rows[2]], tasks)], []);
});

test("user and activity rows never become outcome hosts", () => {
  const rows = [
    {
      key: "user",
      kind: "message",
      row: { item: { type: "user_message", messageId: "fact", runId: "run" } },
    },
    { key: "activity", kind: "activity" },
  ];
  assert.deepEqual(
    [...outcomeHosts(rows, [{ id: "task", chatMessages: ["fact"], chatRuns: ["run"] }])],
    [],
  );
});
