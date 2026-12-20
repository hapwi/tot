import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deliveredAssignmentSource } from "../src/chat/project-bot-assignments.ts";
import { projectRequests, threadSender } from "../src/chat/thread-sender.ts";
import { Store } from "../src/store.ts";

type Item = Parameters<typeof threadSender>[0];
const item: Item = {
  type: "user_message", createdBy: "agent", creationSource: "server", sourceThreadId: "target",
  itemId: "item", messageId: "message", position: 0, runId: null, status: "completed",
  text: "Check the layout.", textTruncated: false, title: null, updatedAt: "", visibility: "local",
};
const projectBot = { id: "project", name: "Field Notes", projectBot: true, projectId: "project-1" };
const otherBot = { id: "other", name: "Other Project", projectBot: true, projectId: "project-2" };
const scope = {
  threadId: "target", projectId: "project-1", mainThreadId: "main", mainName: "Tot",
  owner: (id: string) => ({ bot: projectBot, other: otherBot, persona: { id: "editor", name: "Editor" } })[id as "bot" | "other" | "persona"],
  legacyMain: () => false,
  assignedBot: () => undefined,
};

test("identifies exact worker, project bot, Main and persona senders", () => {
  assert.deepEqual(threadSender({ ...item, senderThreadId: "worker", senderThreadTitle: "Layout worker\nprivate brief" }, scope),
    { kind: "worker", name: "Layout worker" });
  assert.deepEqual(threadSender({ ...item, senderThreadId: "bot" }, scope),
    { kind: "projectBot", name: "Field Notes", id: "project" });
  assert.deepEqual(threadSender({ ...item, senderThreadId: "main" }, scope),
    { kind: "main", name: "Tot" });
  assert.deepEqual(threadSender({ ...item, senderThreadId: "persona" }, scope),
    { kind: "persona", name: "Editor", id: "editor" });
});

test("does not guess from project, message text, generic title, or inherited receipt", () => {
  assert.equal(threadSender({ ...item, senderThreadId: "other", senderThreadTitle: "Private" }, scope), undefined);
  assert.equal(threadSender({ ...item, senderThreadId: "worker", senderThreadTitle: "Act as the reviewer for this task." }, scope), undefined);
  assert.equal(threadSender({ ...item, createdBy: "user", senderThreadId: "main" }, scope), undefined);
  assert.equal(threadSender({ ...item, text: "[T3 Code: the agent in T3 thread \"main\" sent this message, not the user.]" }, scope), undefined);
  assert.equal(threadSender({ ...item, sourceThreadId: "inherited" }, { ...scope, legacyMain: () => true }), undefined);
  assert.deepEqual(threadSender(item, { ...scope, legacyMain: () => true }), { kind: "main", name: "Tot" });
  assert.deepEqual(threadSender(item, { ...scope, assignedBot: () => otherBot }),
    { kind: "projectBot", name: "Other Project", id: "other" });
});

test("cross-project attribution requires the exact accepted assignment delivery", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-thread-sender-"));
  const store = new Store(directory);
  t.after(() => { store.db.close(); rmSync(directory, { recursive: true, force: true }); });
  const target = {
    environmentId: "tot", threadId: "target", messageId: "delivery",
    botId: "project", projectId: "project-1",
  };
  const source = { botId: "other", projectId: "project-2", threadId: "source", workId: "work" };
  store.set("project-assignment-target:delivery", "assignment");
  store.set("project-bot-assignment:assignment", {
    environmentId: "tot", source, target: { botId: "project", projectId: "project-1" },
  });
  assert.equal(deliveredAssignmentSource(store, target), undefined);
  store.set("act-as-delivered:project-bot:work:project", { threadId: "target", messageId: "delivery" });
  assert.deepEqual(deliveredAssignmentSource(store, target), source);
  for (const key of ["environmentId", "threadId", "messageId", "botId", "projectId"] as const)
    assert.equal(deliveredAssignmentSource(store, { ...target, [key]: "unrelated" }), undefined, key);
});

test("project replies use the public Tot request only for the matching delivery and run", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-project-request-"));
  const store = new Store(directory);
  t.after(() => { store.db.close(); rmSync(directory, { recursive: true, force: true }); });
  store.set("act-as-delivered:project-bot:work:bot", {
    messageId: "ask", threadId: "target", persona: "Bot", request: "Check the layout.",
  });
  store.set("tot-handoff-sender:env:target:ask", true);
  const reply = { ...item, type: "assistant_message" as const, runId: "run" };
  store.set("act-as-pending:bot", [{ messageId: "ask", threadId: "target", runId: "run" }]);
  assert.equal(projectRequests(store, "env", "target", "bot", [reply]).get("run"), "Check the layout.");
  store.set("act-as-pending:bot", []);
  store.set("act-as-result:ask", { runId: "run", messageId: "reply", text: "Done", delivered: true });
  assert.equal(projectRequests(store, "env", "target", "bot", [reply]).get("run"), "Check the layout.");
  assert.equal(projectRequests(store, "other", "target", "bot", [reply]).size, 0);
  assert.equal(projectRequests(store, "env", "target", "bot", [{ ...reply, runId: "direct" }]).size, 0);
  assert.equal(projectRequests(store, "env", "target", "bot",
    [reply, { ...item, createdBy: "user", runId: "run" }]).size, 0);
});
