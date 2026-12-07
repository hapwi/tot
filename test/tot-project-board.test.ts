import assert from "node:assert/strict";
import test from "node:test";
import { projectBoard } from "../src/chat/project-board.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { activeProjectWork } from "../src/chat/project-bots.ts";

test("the board finds a file overlap without asking another worker and ignores ended runs", async (t) => {
  const projects = [{ id: "product", title: "Product" }, { id: "other", title: "Other" }];
  const worker = (id: string, projectId = "product") => ({
    id, projectId, title: "Implement the feature", branch: "dev/" + id,
    activeRunId: id + ":run", status: "running", lineage: { parentThreadId: "lead", relationshipToParent: "subagent" },
  });
  const snapshot = { projects, threads: [worker("a"), worker("b"), worker("c", "other")] };
  const values = new Map<string, unknown>([
    ["connection", { environmentId: "host" }], ["discovery", { projects }],
  ]);
  const set = t.mock.fn((name: string, value: unknown) => values.set(name, value));
  let snapshots = 0;
  const chat = {
    store: { get: (key: string) => values.get(key), set, delete: (key: string) => values.delete(key) },
    rpc: { runtime: () => ({ environmentId: "host" }), shellSnapshot: async () => { snapshots++; return snapshot; } },
    projectWorkFeed: { view: () => ({ live: true, snapshot }) },
  } as unknown as T3ChatCoordinator;
  const a = { environmentId: "host", projectId: "product", threadId: "a", runId: "a:run" };
  const b = { ...a, threadId: "b", runId: "b:run" };
  const legacy = activeProjectWork(chat.store, snapshot as never, "product");
  assert.equal(legacy.length, 2);
  assert.ok(legacy.every((row) => !("paths" in row)), "the old live roster does not tell workers where they overlap");
  const publish = { action: "set", paths: ["src/ui"], note: "Own layout" };
  await projectBoard(chat, a, publish, () => {});
  await projectBoard(chat, a, publish, () => {});
  assert.equal(set.mock.callCount(), 1, "a retry doesn't write a second note");
  const result = await projectBoard(chat, b,
    { action: "set", paths: ["src/ui/form.ts", "src/api.ts"] }, () => {});
  assert.deepEqual(result, {
    saved: true, threadId: "b", overlaps: [{ threadId: "a", branch: "dev/a", paths: ["src/ui/form.ts"] }],
    coverage: "complete",
  });
  assert.equal(snapshots, 0, "the board reused the live project feed");
  await assert.rejects(projectBoard(chat, b, { projectId: "other" }, () => {}), /authorized project/);
  await assert.rejects(projectBoard(chat, b, { action: "set", paths: ["../hidden"] }, () => {}), /repo-relative/);
  snapshot.threads[0]!.activeRunId = "a:new";
  const current = await projectBoard(chat, b, { action: "set", paths: ["src/ui/form.ts"] }, () => {});
  assert.deepEqual(current.overlaps, []);
  t.diagnostic("Same overlap fixture: roster alone 0 exact overlap signals, board 1. 0 peer messages and 0 fresh snapshots.");
});
