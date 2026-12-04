import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { projectActivity, projectBotId, projectBots, workerTiming } from "../src/chat/project-bots.ts";
import { Store } from "../src/store.ts";
import { nativeThread } from "./fixtures/native-projection.ts";

test("project activity verifies native lineage", t => {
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
  rows.unshift(...Array.from({ length: 300 }, (_, i) => worker(`history-${i}`, retained, "completed")));
  rows.push(
    worker("visible", retained, "running"),
    worker("nested-live", "visible", "running"),
    worker("nested-foreign", "visible", "running", "other"),
    { ...worker("nested-held", "visible", "completed"), heldQueueCount: 2 },
    { ...worker("paused", retained, "interrupted"), latestRunId: "paused-run" },
  );
  store.set("stopped-run:paused-run", { threadId: "paused", stopMode: "pause" });
  const get = store.get.bind(store);
  let catalogReads = 0;
  t.mock.method(store, "get", (key: string, ...args: unknown[]) => {
    if (key === "discovery") catalogReads++;
    return (get as (...params: unknown[]) => unknown)(key, ...args);
  });
  const read = (environmentId = "env") => projectActivity(store, registry, environmentId,
    { id: current, projectId: "p" }, rows);
  const value = read();
  assert.deepEqual(value.workers.map(worker => worker.threadId), ["independent", "held", "visible", "paused"]);
  assert.equal(value.workers.find(worker => worker.threadId === "held")?.status, "queued");
  assert.equal(value.workers.find(worker => worker.threadId === "held")?.attention, undefined);
  assert.equal(value.workers.find(worker => worker.threadId === "visible")?.activeSubagentCount, 1);
  assert.equal(value.workers.find(worker => worker.threadId === "paused")?.paused, true);
  assert.equal(catalogReads, 1, "decode the provider catalog at most once for an activity roster");
  rows.push(...Array.from({ length: 10 }, (_, i) => worker(`more-${i}`, current, "running")));
  catalogReads = 0;
  const capped = read();
  assert.equal(capped.workers.length, 12);
  assert.equal(capped.omittedWorkers, 2);
  assert.deepEqual(capped.workers.slice(0, 4), value.workers);
  assert.equal(catalogReads, 1);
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
