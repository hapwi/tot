import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import { projectRecoveryProof } from "../backend/apps/server/src/totProjectRecovery.ts";
import { authorizeProjectRecovery } from "../src/chat/project-limit-recovery.ts";
import { actingFor, bindActingFor } from "../src/acting-for.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { settledWorkerShell, workspaceWorkerState } from "../src/chat/project-bots.ts";
import { Store } from "../src/store.ts";

test("project reset uses the exact persisted owner and cannot lift a stop or hold", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-reset-owner-"));
  const secretFile = join(directory, "gateway.key");
  writeFileSync(secretFile, "fixture");
  let store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const environmentId = "env";
  const claim = {
    projectId: "project", parentThreadId: "tot-project-bot:project", threadId: "worker",
    runIds: ["failed-run"], originalTaskId: "task",
  };
  const { projectId, parentThreadId, threadId } = claim;
  const owner = { environmentId, threadId, projectId, route: "child" as const, dispatch: "accepted" };
  store.set(`project-bot-thread:${parentThreadId}`, "bot");
  bindActingFor(store, { ...owner, originId: "first", taskId: "task" });
  bindActingFor(store, { ...owner, originId: "followup", runId: "failed-run" });
  store.close();
  store = new Store(directory);
  const chat = {
    store, session: () => ({ id: "session", backend: "tot-t3", environmentId }),
    rpc: { runtime: () => ({ environmentId, secretFile }) },
    actAs: { threadOwner: (id: string) => id === parentThreadId ? { id: "bot", projectBot: true, projectId } : null },
  } as unknown as T3ChatCoordinator;
  const request = (value = claim, secret = "fixture") => authorizeProjectRecovery(chat, {
    method: "POST", socket: { remoteAddress: "127.0.0.1" },
    headers: { authorization: `Bearer ${projectRecoveryProof(secret, JSON.stringify(value))}` },
  } as IncomingMessage, value);
  assert.equal(await request(), true);
  assert.equal(await request(claim, "wrong"), null);
  assert.equal(await request({ ...claim, runIds: ["other"], originalTaskId: "unverified" }), false);
  assert.equal(await request({ ...claim, runIds: ["recovered-run", "failed-run"] }), true);
  assert.ok(actingFor(store, { environmentId, threadId, runId: "failed-run" }));
  store.set("stop:followup", true);
  assert.equal(await request(), false);
  assert.equal(await request({ ...claim, runIds: ["recovered-run", "failed-run"] }), false);
  store.set("stop:followup", false);
  store.set("stopped-run:failed-run", { threadId, requestedAt: new Date().toISOString(), stopMode: "pause" });
  assert.equal(await request(), false);
  assert.equal(await request({ ...claim, runIds: ["recovered-run", "failed-run"] }), false);
});

test("Team can keep an Antigravity limit and a historical interruption distinct on reconnect", () => {
  type Shell = Parameters<typeof workspaceWorkerState>[1];
  const store = { get: () => undefined } as unknown as Pick<Store, "get">;
  const shell = {
    id: "neon", title: "Make Tot interactions faster", projectId: "project", providerInstanceId: "antigravity",
    lineage: { parentThreadId: "tot-project-bot:project", relationshipToParent: "subagent" },
    modelSelection: { instanceId: "antigravity", model: "configured-alternative" },
    displayedRunModel: "gemini-4-neon", displayedRunProviderInstanceId: "antigravity",
    status: "failed", lastErrorClass: "usage_limit", latestRunId: "limited-run", latestRunCompletedAt: new Date().toISOString(),
    activeRunId: null, pendingRuntimeRequest: null,
  } as Shell;
  const reconnect = JSON.parse(JSON.stringify(shell)) as Shell;
  const worker = workspaceWorkerState(store, reconnect)!;
  assert.equal(worker.run.status, "failed");
  assert.equal(worker.run.model, "gemini-4-neon");
  assert.equal(worker.run.snooze?.kind, "usage-limit");
  assert.equal(worker.run.snooze?.until, undefined);
  assert.equal(settledWorkerShell(reconnect, store, worker.run), null);

  const history = { ...reconnect, settledAt: "2030-01-01T00:00:00Z", settledOverride: "settled" as const,
    status: "interrupted" as const, lastErrorClass: null };
  const interrupted = workspaceWorkerState(store, history)!;
  assert.equal(interrupted.run.snooze, undefined);
  assert.deepEqual(settledWorkerShell(history, store, interrupted.run), {
    threadId: "neon", parentThreadId: "tot-project-bot:project", projectId: "project",
    title: "Make Tot interactions faster", settledAt: history.settledAt, settled: true,
    finishedAtMs: Date.parse(shell.latestRunCompletedAt!),
    status: "interrupted", model: "gemini-4-neon", driverKind: undefined,
  });
});
