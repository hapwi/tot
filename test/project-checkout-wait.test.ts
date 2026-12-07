import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { actingFor, bindActingFor } from "../src/acting-for.ts";
import { settledWorkerShell, workspaceWorkerState } from "../src/chat/project-bots.ts";
import { ProjectCheckoutWaits, projectCheckoutWaitPrefix } from "../src/chat/project-checkout-wait.ts";
import type { ChatCommand, ChatProjection } from "../src/chat/contracts.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { Store } from "../src/store.ts";
import { nativeProjection, nativeRun, nativeThread } from "./fixtures/native-projection.ts";

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "tot-checkout-wait-"));
  const root = join(home, "project");
  const isolated = join(home, "isolated");
  mkdirSync(root);
  mkdirSync(isolated);
  let store = new Store(home);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const environmentId = "env";
  const parent = nativeThread("tot-project-bot:project");
  const thread = nativeThread("worker", {
    lineage: { parentThreadId: parent.id, rootThreadId: parent.id, relationshipToParent: "subagent" },
  });
  const prior = nativeRun("worker-turn", thread.id, "completed", { delegatedTaskId: "original-task" });
  const worker = nativeProjection({ thread, runs: [prior] });
  const running = nativeRun("writer-turn", "writer", "running");
  const writer = nativeProjection({ thread: nativeThread("writer"), runs: [running] });
  const resource = nativeProjection({
    thread: nativeThread("resource-check", { worktreePath: isolated }),
    runs: [nativeRun("concurrent-turn", "resource-check", "running")],
  });
  const shellThread = ({ thread, runs }: ChatProjection) => {
    const latest = runs.at(-1)!;
    return { ...thread, status: latest.status, latestRunId: latest.id,
      activeRunId: latest.status === "running" ? latest.id : null };
  };
  const commands: ChatCommand[] = [];
  const projections = new Map([worker, writer, resource].map(p => [p.thread.id, p]));
  const session = { id: "chat", environmentId, epoch: "epoch", backend: "tot-t3" };
  const chat = {
    get store() { return store; },
    actAs: { threadOwner: () => ({ projectBot: true, projectId: "project" }) },
    session: () => session,
    requireSession: () => session,
    rpc: {
      runtime: () => ({ environmentId }),
      projectSnapshot: () => [{ id: "project", workspaceRoot: root }],
      shellSnapshot: () => ({ projects: [{ id: "project", workspaceRoot: root }],
        threads: [...projections.values()].map(shellThread) }),
      request: (method: string, args: { threadId: string }) => {
        assert.equal(method, "orchestration.getThreadProjection");
        return projections.get(args.threadId)!;
      },
    },
    command(command: ChatCommand) {
      assert.equal(command.type, "message.dispatch");
      commands.push(command);
      assert.equal(command.threadId, thread.id);
      assert.deepEqual(command.expectedIdleRun, { runId: prior.id, branch: null, worktreePath: null });
      worker.runs.push(nativeRun("accepted", thread.id, "running", {
        ordinal: 2, userMessageId: command.messageId, delegatedTaskId: "continued-task",
      }));
      throw new Error("The server accepted the command, but its reply was lost.");
    },
  } as unknown as T3ChatCoordinator;
  store.set("chat-t3-runtime", { environmentId });
  bindActingFor(store, { originId: "request", dispatch: "original", route: "child",
    environmentId, threadId: thread.id, runId: prior.id, taskId: "original-task", projectId: "project" });
  const args = { threadId: thread.id, runId: prior.id, blockingThreadId: writer.thread.id,
    blockingRunId: running.id };
  return {
    chat, parent, args, commands, worker, writer, resource, root, isolated,
    recordKey: `${projectCheckoutWaitPrefix}${environmentId}:${thread.id}`,
    readWorker: () => shellThread(worker),
    finishWriter: () => { writer.runs[0] = { ...running, status: "completed", completedAt: running.startedAt }; },
    reopen: () => { store.close(); store = new Store(home); return new ProjectCheckoutWaits(chat); },
  };
}

test("the same worker is snoozed until handback, then starts once across lost response and restart", async t => {
  const f = fixture(t);
  const waits = new ProjectCheckoutWaits(f.chat);
  type Shell = Parameters<typeof workspaceWorkerState>[1];
  const row = f.readWorker() as Shell;
  const record = (action: "wait" | "release") => waits.record(f.parent, { ...f.args, action }, () => {});

  assert.equal(settledWorkerShell(row, f.chat.store, workspaceWorkerState(f.chat.store, row)?.run)?.status, "completed");
  assert.equal((await record("wait")).status, "waiting");
  assert.equal((await record("wait")).status, "waiting");
  const snoozed = workspaceWorkerState(f.chat.store, row)!.run;
  assert.deepEqual(snoozed.snooze, { kind: "checkout", autoResume: true });
  assert.equal(settledWorkerShell(row, f.chat.store, snoozed), null);
  await assert.rejects(record("release"), /exact writer/);
  assert.equal(f.commands.length, 0);

  f.finishWriter();
  f.resource.thread = { ...f.resource.thread, worktreePath: f.root };
  assert.equal((await record("release")).status, "released");
  await waits.check();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.commands.length, 0, "another active run on this path blocks the wake");

  f.resource.thread = { ...f.resource.thread, worktreePath: f.isolated };
  const reopened = f.reopen();
  await reopened.check();
  assert.equal(f.commands.length, 1, "the isolated writer does not block this checkout");
  await reopened.check();
  await reopened.check();
  assert.equal(f.commands.length, 1, "the exact native message reconciles a lost reply");
  const owner = actingFor(f.chat.store, { environmentId: "env", threadId: f.worker.thread.id, runId: "accepted" });
  assert.equal(owner?.originId, "request");
  assert.equal(owner?.taskId, "continued-task");
  assert.equal(workspaceWorkerState(f.chat.store, f.readWorker() as Shell)?.run.status, "running");
});

test("a checkout handback does not lift manual snoozes, holds or stops", async t => {
  const f = fixture(t);
  const waits = new ProjectCheckoutWaits(f.chat);
  await waits.record(f.parent, { ...f.args, action: "wait" }, () => {});
  f.finishWriter();
  f.worker.thread.snoozedUntil = new Date(Date.now() + 60_000).toISOString();
  await waits.record(f.parent, { ...f.args, action: "release" }, () => {});
  await waits.check();
  assert.equal(f.commands.length, 0);
  f.chat.store.set("ordered-work", { items: [{ workId: "request", gate: "deferred" }] });
  f.worker.thread.snoozedUntil = null;
  await waits.check();
  assert.equal(f.commands.length, 0);
  f.chat.store.set("stopped-run:worker-turn", true);
  f.chat.store.delete("ordered-work");
  await waits.check();
  assert.equal(f.commands.length, 0);
  assert.equal(f.chat.store.get<{phase: string}>(f.recordKey)?.phase, "retired");
});
