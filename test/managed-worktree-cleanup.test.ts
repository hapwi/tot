import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import { CoordinatorBase } from "../src/provider/coordinator-base.ts";
import { cleanupManagedWorktree } from "../src/managed-worktree-cleanup.ts";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-managed-closeout-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  store.set("chat-t3-runtime", { environmentId: "owned" } as never);
  const target = { projectId: "project", path: "/managed/feature", branch: "feature",
    expectedHead: "a".repeat(40), deliveredCommit: "b".repeat(40), threadIds: ["thread"] };
  const result = { entries: [{ path: target.path, outcome: "removed", reason: "Delivered checkout closed out" }] };
  const calls: unknown[] = [];
  let supported = true;
  t.mock.method(T3ChatClient.prototype, "descriptor", async () => ({ capabilities: { totManagedWorktreeCleanup: supported } }));
  t.mock.method(T3ChatClient.prototype, "request", async (...args: unknown[]) => { calls.push(args); return result; });
  return { store, target, result, calls, unsupported: () => { supported = false; } };
}

test("managed cleanup never calls an older backend's global sweep", async t => {
  const f = fixture(t);
  f.unsupported();
  await assert.rejects(cleanupManagedWorktree(f.store, f.target), /No removal was attempted/);
  assert.deepEqual(f.calls, []);
});

test("managed cleanup sends one exact native target, without raw removal or a global sweep", async t => {
  const f = fixture(t);
  assert.deepEqual(await cleanupManagedWorktree(f.store, f.target), f.result);
  assert.deepEqual(f.calls, [["server.runStorageCleanup", { worktree: f.target }, { mutation: true, timeoutMs: 300000 }]]);
});

test("managed cleanup preserves an explicitly stopped owner", async t => {
  const f = fixture(t);
  const work = { id: "work", project_id: "project", coordinator_id: "chat", request: "Delivered work",
    prompt: "", status: "completed", created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  f.store.put("work", work as never);
  f.store.set(`workers:${work.id}`, [{ environmentId: "owned", projectId: f.target.projectId,
    threadId: "thread", runId: "run" }] as never);
  f.store.set(`stop:${work.id}`, true as never);
  await assert.rejects(cleanupManagedWorktree(f.store, f.target), /Explicitly stopped/);
  assert.deepEqual(f.calls, []);
});

test("an explicit request can use Tot's cleanup tool without a shipment record or worker handoff", async t => {
  const f = fixture(t);
  const work = { id: "user", run_id: "run", request: "Remove the clean, merged worktrees from this project." };
  f.store.set("provider-input:input", { workId: work.id } as never);
  let verified = 0;
  const context = { store: f.store, session: () => ({ activeInputId: "input" }), work: () => work,
    worker: { connection: () => ({ owner: "tot", environmentId: "owned" }) },
    source: () => ({ assertCurrent() {}, verify: async () => { verified++; } }) };
  const invoke = (evidence: string) => CoordinatorBase.prototype.tool.call(context as never, "session", "tot_cleanup", { target: f.target, evidence });
  await assert.rejects(invoke("An unrelated approval"), /exact cleanup instruction/);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await invoke(work.request), f.result);
  assert.equal(verified, 1);
  assert.equal(f.calls.length, 1);
  f.store.set("work-kind:user", "provider-control");
  await assert.rejects(invoke(work.request), /background news grants no deletion authority/);
  assert.equal(f.calls.length, 1);
});
