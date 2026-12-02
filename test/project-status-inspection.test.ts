import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { projectActivity, projectBotId, projectBots, workerTiming } from "../src/chat/project-bots.ts";
import { Store } from "../src/store.ts";
import { nativeThread } from "./fixtures/native-projection.ts";

test("project activity verifies native lineage and keeps recorded reviews visible", t => {
  const directory = mkdtempSync(join(tmpdir(), "project-inspection-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  store.set("connection", { owner: "tot", environmentId: "env" });
  store.set("chat-t3-runtime", { environmentId: "env" });
  store.set("discovery", { projects: [{ id: "p", title: "Calendar", workspaceRoot: directory }] });
  const bot = projectBots(store)[0]!;
  const current = "tot-project-bot:current", retained = "tot-project-bot:retained";
  const registry = { threadOwner: () => bot, threadIdsOf: () => [current, retained, "superseded"] };
  for (const id of [current, retained, "superseded"]) {
    store.set(`project-bot-thread:${id}`, id === "superseded" ? projectBotId("env", "other") : bot.id);
    store.set(`act-as-thread-project:${id}`, "p");
  }
  const team = { environmentId: "env", projectId: "p", projectBot: retained, owner: "owner",
    branch: "Calendar", checkout: directory, assignments: [
      { id: "review", title: "Review", status: "ready", files: [], threadId: "finished" },
      { id: "live", title: "Layout", status: "editing", files: [], threadId: "contributor" },
      { id: "missing", title: "Old work", status: "assigned", files: [], threadId: "gone" },
      { id: "wrong-parent", title: "Reassigned", status: "editing", files: [], threadId: "foreign" },
      { id: "wrong-project", title: "Moved", status: "assigned", files: [], threadId: "moved" },
    ] };
  store.set("shared-project-work:valid", team);
  store.set("shared-project-work:wrong-env", { ...team, environmentId: "other" });
  store.set("shared-project-work:wrong-project", { ...team, projectId: "other" });
  store.set("shared-project-work:superseded", { ...team, projectBot: "superseded" });
  store.set("shared-project-work:finished", { ...team, completed: { outcome: "reviewed" } });
  for (let index = 0; index < 13; index++)
    store.set(`shared-project-work:idle:${index}`, { ...team, owner: `missing-${index}`, assignments: [] });

  type Row = Parameters<typeof projectActivity>[4][number];
  const worker = (id: string, parent: string, status: Row["status"], projectId = "p") => ({
    ...nativeThread(id, { projectId, lineage: { parentThreadId: parent,
      relationshipToParent: "subagent", rootThreadId: parent } }),
    status, activeRunId: status === "running" ? `run:${id}` : null,
  } as Row);
  const rows = [
    worker("owner", retained, "completed"), worker("contributor", "owner", "running"),
    worker("finished", "owner", "completed"), worker("foreign", "another-owner", "running"),
    worker("moved", "owner", "running", "other"), worker("independent", current, "queued"),
    worker("outsider", "superseded", "running"),
    { ...worker("held", current, "completed"), heldQueueCount: 3,
      pendingRuntimeRequest: { id: "old-question", kind: "user_input" as const, createdAt: "2026-12-01T00:00:00Z" } },
    { ...worker("stale", current, "completed"),
      pendingRuntimeRequest: { id: "prior-question", kind: "user_input" as const, createdAt: "2026-12-01T00:00:00Z" } },
  ];
  const read = (environmentId = "env") => projectActivity(store, registry, environmentId,
    { id: current, projectId: "p" }, rows);
  const value = read();
  assert.deepEqual(value.workers.map(worker => worker.threadId), ["independent", "held"]);
  assert.equal(value.workers.find(worker => worker.threadId === "held")?.status, "queued");
  assert.equal(value.workers.find(worker => worker.threadId === "held")?.attention, undefined);
  assert.equal(value.workspaces.length, 12);
  assert.equal(value.omittedWorkspaces, 2);
  const first = value.workspaces[0]!;
  assert.equal(first.title, "Calendar");
  assert.equal(first.ownerRun?.status, "completed");
  assert.deepEqual(first.assignments.map(task => [task.id, task.recordedStatus, task.run?.status]), [
    ["live", "editing", "running"], ["review", "ready", "completed"], ["missing", "assigned", undefined],
    ["wrong-parent", "editing", undefined], ["wrong-project", "assigned", undefined],
  ]);
  assert.equal(first.assignments[0]!.run?.activeRunId, "run:contributor");
  assert.throws(() => read("other"), /registered project bot/);
  store.delete(`project-bot-thread:${current}`);
  assert.throws(() => read(), /registration changed/);
});

test("worker timers tick only for live runs and freeze at a recorded finish", () => {
  const start = "2026-12-01T10:00:00Z";
  const end = "2026-12-01T10:01:24Z";
  assert.deepEqual(workerTiming("running", start), { timing: { startMs: Date.parse(start) } });
  assert.deepEqual(workerTiming("interrupted", start, end), {
    timing: { startMs: Date.parse(start), endMs: Date.parse(end) },
  });
  assert.deepEqual(workerTiming("paused", start), {});
  assert.deepEqual(workerTiming("completed", end, start), {});
  assert.deepEqual(workerTiming("running", undefined), {});
});
