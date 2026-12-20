import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { once, EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { actingFor, bindActingFor } from "../src/acting-for.ts";
import { appConnectionGateway } from "../src/chat/app-connection-gateway.ts";
import { NativeMcp } from "../src/chat/native-mcp.ts";
import { settledWorkerShell, workspaceWorkerState } from "../src/chat/project-bots.ts";
import { ProjectWorkerWaits, projectQaWaitTool, workerQaWaitTool, workerWaitKey } from "../src/chat/project-worker-wait.ts";
import {
  configuredQaLeases,
  localQaLeases,
  trustedSshQaHost,
  type QaLeaseSource,
  type RemoteQaLeaseTransport,
  type TrustedSshQaHost,
} from "../src/chat/project-qa-leases.ts";
import type { ChatCommand, ChatProjection } from "../src/chat/contracts.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { Store } from "../src/store.ts";
import { nativeProjection, nativeRun, nativeThread } from "./fixtures/native-projection.ts";

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "tot-checkout-wait-"));
  const root = join(home, "project");
  const isolated = join(home, "isolated");
  const leases = join(home, "leases");
  mkdirSync(root);
  mkdirSync(isolated);
  mkdirSync(leases);
  let store = new Store(home);
  let waits: ProjectWorkerWaits;
  t.after(() => {
    waits?.close();
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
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
  const dispatched = new EventEmitter();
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
      assert.deepEqual(command.expectedIdleRun, { runId: prior.id, branch: worker.thread.branch,
        worktreePath: worker.thread.worktreePath });
      worker.runs.push(nativeRun("accepted", thread.id, "running", {
        ordinal: 2, userMessageId: command.messageId, delegatedTaskId: "continued-task",
      }));
      dispatched.emit("accepted");
      throw new Error("The server accepted the command, but its reply was lost.");
    },
  } as unknown as T3ChatCoordinator;
  store.set("chat-t3-runtime", { environmentId });
  bindActingFor(store, { originId: "request", dispatch: "original", route: "child",
    environmentId, threadId: thread.id, runId: prior.id, taskId: "original-task", projectId: "project" });
  const args = { threadId: thread.id, runId: prior.id, blockingThreadId: writer.thread.id,
    blockingRunId: running.id };
  const dependency = { host: "local", deviceId: "01234567-0123-4567-89AB-0123456789AB",
    cacheKey: "0123456789abcdef01234567" };
  const start = (source = localQaLeases(leases)) => { waits = new ProjectWorkerWaits(chat, source); return waits; };
  return {
    chat, parent, args, commands, worker, writer, resource, root, isolated, leases, dependency, dispatched,
    recordKey: workerWaitKey(environmentId, thread.id),
    qaWait: { threadId: thread.id, runId: prior.id, dependency },
    deviceLease: join(leases, `device-${dependency.deviceId}`),
    cacheLease: join(leases, `build-${dependency.cacheKey}`),
    readWorker: () => shellThread(worker),
    finishWriter: () => { writer.runs[0] = { ...running, status: "completed", completedAt: running.startedAt }; },
    start,
    reopen: (source?: QaLeaseSource) => { waits.close(); store.close(); store = new Store(home); return start(source); },
  };
}

test("Activity retains the branch and short worktree name after a thread finishes", t => {
  const f = fixture(t);
  const row = { ...f.readWorker(), branch: "feat/import", worktreePath: "/tmp/checkouts/import-1" } as Parameters<typeof workspaceWorkerState>[1];
  const run = workspaceWorkerState(f.chat.store, row)!.run;
  const finished = settledWorkerShell(row, f.chat.store, run);
  for (const state of [run, finished]) {
    assert.equal(state?.branch, "feat/import");
    assert.equal(state?.worktree, "import-1");
  }
});

test("the same worker is snoozed until handback, then starts once across lost response and restart", async t => {
  const f = fixture(t);
  const waits = f.start();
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
  const waits = f.start();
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

test("shared QA waits across checkouts and wakes on release of both runner leases", async t => {
  const f = fixture(t);
  f.writer.thread.worktreePath = f.isolated;
  mkdirSync(f.deviceLease);
  mkdirSync(f.cacheLease);
  const completed = f.worker.runs[0]!;
  f.worker.runs[0] = { ...completed, status: "running", completedAt: null };
  const waits = f.start();
  await assert.rejects(waits.record(f.parent, { ...f.args, action: "wait" }, () => {}), /does not share/);
  const register = () => waits.recordQaWait(f.parent, f.qaWait, () => {});
  assert.deepEqual((await Promise.all([register(), register()])).map(result => result.status), ["waiting", "waiting"]);
  type Shell = Parameters<typeof workspaceWorkerState>[1];
  assert.equal(workspaceWorkerState(f.chat.store, f.readWorker() as Shell)?.run.snooze, undefined);
  f.worker.runs[0] = completed;
  await waits.check();
  const row = f.readWorker() as Shell;
  const snoozed = workspaceWorkerState(f.chat.store, row)!.run;
  assert.deepEqual(snoozed.snooze, { kind: "qa", autoResume: true });
  assert.equal(settledWorkerShell(row, f.chat.store, snoozed), null);

  f.finishWriter();
  rmSync(f.deviceLease, { recursive: true });
  await waits.check();
  assert.equal(f.commands.length, 0, "writer completion and a free simulator do not release a retained cache lease");

  const accepted = once(f.dispatched, "accepted", { signal: AbortSignal.timeout(2500) });
  rmSync(f.cacheLease, { recursive: true });
  await accepted;
  const reopened = f.reopen();
  mkdirSync(f.deviceLease);
  await reopened.check();
  assert.equal(f.commands.length, 1, "restart recognizes an accepted wake even after another job takes a lease");
  assert.equal((await reopened.recordQaWait(f.parent, f.qaWait, () => {})).status, "accepted");
  assert.equal(actingFor(f.chat.store, { environmentId: "env", threadId: f.worker.thread.id,
    runId: "accepted" })?.originId, "request");
});

test("a QA lease released while Tot was offline cannot bypass held instructions or stops", async t => {
  const f = fixture(t);
  mkdirSync(f.cacheLease);
  const waits = f.start();
  await waits.recordQaWait(f.parent, f.qaWait, () => {});
  await waits.check();
  waits.close();
  rmSync(f.cacheLease, { recursive: true });
  const held = nativeRun("held-instruction", f.worker.thread.id, "queued", { ordinal: 2, queueHeld: true });
  f.worker.runs.push(held);
  const reopened = f.reopen();
  await reopened.check();
  assert.equal(f.commands.length, 0);
  assert.deepEqual(f.worker.runs.at(-1), held);
  f.worker.runs.pop();
  f.chat.store.set("stopped-run:worker-turn", true);
  await reopened.check();
  assert.equal(f.commands.length, 0);
  assert.equal(f.chat.store.get<{phase: string}>(f.recordKey)?.phase, "retired");
});

test("a QA handoff released before observers attach still wakes the same worker on restart", async t => {
  const f = fixture(t);
  mkdirSync(f.deviceLease);
  const waits = f.start();
  await waits.recordQaWait(f.parent, f.qaWait, () => {});
  await waits.check();
  waits.close();
  rmSync(f.deviceLease, { recursive: true });
  const reopened = f.reopen();
  await reopened.check();
  await reopened.check();
  assert.equal(f.commands.length, 1);
  assert.equal(f.chat.store.get<{phase: string}>(f.recordKey)?.phase, "accepted");
});

test("a stop posted during a QA lease read still wins", async t => {
  const f = fixture(t);
  const source = localQaLeases(f.leases);
  const waits = f.start({
    ...source,
    async available(dependency) {
      const available = await source.available(dependency);
      f.chat.store.set("stopped-run:worker-turn", true);
      return available;
    },
  });
  await waits.recordQaWait(f.parent, f.qaWait, () => {});
  await waits.check();
  assert.equal(f.commands.length, 0);
  await waits.check();
  assert.equal(f.chat.store.get<{phase: string}>(f.recordKey)?.phase, "retired");
});

test("project worker registers a QA wait via tot_qa_wait, becomes snoozed, and wakes once when remote Mac leases clear", async t => {
  const f = fixture(t);
  const secret = randomBytes(32).toString("base64url");
  const secretFile = join(f.root, ".secret");
  writeFileSync(secretFile, secret);

  let remoteDeviceLeased = true;
  let remoteCacheLeased = true;
  let remoteAvailableFails = false;
  let activeWatches = 0;
  let watchChanged = () => {};
  let watchDisconnected = () => {};
  const watchedHosts: TrustedSshQaHost[] = [];

  const transport: RemoteQaLeaseTransport = {
    async available(host, dep) {
      assert.equal(host.id, "mac-studio");
      assert.equal(dep.deviceId, f.dependency.deviceId);
      assert.equal(dep.cacheKey, f.dependency.cacheKey);
      if (remoteAvailableFails) throw new Error("SSH disconnected");
      return !remoteDeviceLeased && !remoteCacheLeased;
    },
    watch(host, changed, disconnected) {
      watchedHosts.push(host);
      activeWatches++;
      let alive = true;
      watchChanged = () => { if (alive) changed(); };
      watchDisconnected = () => {
        if (!alive) return;
        alive = false;
        activeWatches--;
        disconnected();
      };
      return () => {
        if (!alive) return;
        alive = false;
        activeWatches--;
      };
    },
  };

  const remoteHosts: unknown[] = [
    { id: "mac-studio", label: "Mac Studio", target: "hapwi@mac-studio.ts.net", port: 2222 },
  ];
  const remoteSource = configuredQaLeases(async () => remoteHosts, {
    local: localQaLeases(undefined),
    transport,
  });

  // Verify boundary rejection of malformed SSH host configs.
  assert.equal(trustedSshQaHost({ id: "local", target: "mac" }), null);
  assert.equal(trustedSshQaHost({ id: "bad", target: "-oProxyCommand=evil" }), null);
  assert.equal(trustedSshQaHost({ id: "bad", target: "host with space" }), null);
  assert.equal(trustedSshQaHost({ id: "bad", target: "mac", port: 70000 }), null);
  assert.deepEqual(trustedSshQaHost(remoteHosts[0]), {
    id: "mac-studio", target: "hapwi@mac-studio.ts.net", port: 2222,
  });

  const waits = f.start(remoteSource);
  const completed = f.worker.runs[0]!;
  f.worker.thread.activeProviderThreadId = "provider-thread-1";
  f.worker.providerThreads = [{
    id: "provider-thread-1",
    providerInstanceId: "codex-one",
    providerSessionId: "session-1",
    driver: "codex",
  } as never];
  f.worker.runs[0] = { ...completed, status: "running", completedAt: null, providerThreadId: "provider-thread-1" };

  // Also add a non-project top-level thread to verify tot_qa_wait is hidden from it.
  const topLevel = nativeProjection({
    thread: nativeThread("top-level", { activeProviderThreadId: "provider-thread-top" }),
    runs: [nativeRun("top-run", "top-level", "running", { providerThreadId: "provider-thread-top" })],
  });
  topLevel.providerThreads = [{
    id: "provider-thread-top",
    providerInstanceId: "codex-one",
    providerSessionId: "session-top",
    driver: "codex",
  } as never];

  const baseRequest = f.chat.rpc.request as (method: string, args: { threadId: string }) => unknown;
  const gatewayChat = Object.assign(f.chat, {
    active: () => true,
    nativeMcp: {
      client: () => ({ rpc: async (method: string) => method === "tools/list" ? { tools: [] } : {} }),
      workerWaits: waits,
    },
    rpc: {
      ...f.chat.rpc,
      runtime: () => ({ environmentId: "env", secretFile }),
      config: async () => ({ providers: [], settings: { deviceHosts: remoteHosts } }),
      request: (method: string, reqArgs: { threadId: string }) =>
        reqArgs.threadId === "top-level" ? topLevel : baseRequest(method, reqArgs),
    },
  }) as unknown as T3ChatCoordinator;

  const callGateway = async (threadId: string, sessionId: string, body: Record<string, unknown>) => {
    const payload = Buffer.from(JSON.stringify({
      environmentId: "env",
      threadId,
      providerInstanceId: "codex-one",
      runtimeProviderSessionId: sessionId,
      kind: "project-apps",
    })).toString("base64url");
    const sig = createHmac("sha256", secret).update(payload).digest("base64url");
    let status = 0;
    let raw = "";
    const req = { method: "POST", headers: { authorization: `Bearer ${payload}.${sig}` } } as unknown as IncomingMessage;
    const res = {
      writeHead: (code: number) => { status = code; },
      end: (chunk?: string) => { raw = chunk ?? ""; },
    } as unknown as ServerResponse;
    await appConnectionGateway(gatewayChat, { tools: () => [] } as never, req, res, body, { call: async () => ({}) } as never);
    return { status, body: raw ? JSON.parse(raw) : null };
  };

  // Top-level thread does NOT get tot_qa_wait.
  const topList = await callGateway("top-level", "session-top", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(topList.status, 200);
  assert.equal(topList.body.result.tools.some((tool: { name: string }) => tool.name === workerQaWaitTool.name), false);

  // Project worker gets tot_qa_wait.
  const workerList = await callGateway(f.worker.thread.id, "session-1", { jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal(workerList.status, 200);
  assert.equal(workerList.body.result.tools.some((tool: { name: string }) => tool.name === workerQaWaitTool.name), true);

  // Untrusted host is rejected.
  const rejected = await callGateway(f.worker.thread.id, "session-1", {
    jsonrpc: "2.0", id: 3, method: "tools/call",
    params: {
      name: workerQaWaitTool.name,
      arguments: { host: "untrusted-mac", deviceId: f.dependency.deviceId, cacheKey: f.dependency.cacheKey },
    },
  });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.result?.isError, true, "unconfigured host must be rejected");
  assert.match(rejected.body.result?.content?.[0]?.text ?? "", /supported QA lease host/);

  // Worker registers QA wait on trusted remote Mac while running; duplicate call is idempotent.
  const waitArgs = { host: "mac-studio", deviceId: f.dependency.deviceId, cacheKey: f.dependency.cacheKey };
  const reg1 = await callGateway(f.worker.thread.id, "session-1", {
    jsonrpc: "2.0", id: 4, method: "tools/call",
    params: { name: workerQaWaitTool.name, arguments: waitArgs },
  });
  const reg2 = await callGateway(f.worker.thread.id, "session-1", {
    jsonrpc: "2.0", id: 5, method: "tools/call",
    params: { name: workerQaWaitTool.name, arguments: waitArgs },
  });
  assert.equal(reg1.body.result.structuredContent.status, "waiting");
  assert.equal(reg2.body.result.structuredContent.status, "waiting");

  // Worker finishes its independent turn -> Snoozed, not settled.
  f.worker.runs[0] = completed;
  waits.onThreadChanged(f.worker.thread.id);
  await waits.check();
  type Shell = Parameters<typeof workspaceWorkerState>[1];
  const row = f.readWorker() as Shell;
  const snoozed = workspaceWorkerState(f.chat.store, row)!.run;
  assert.deepEqual(snoozed.snooze, { kind: "qa", autoResume: true });
  assert.equal(settledWorkerShell(row, f.chat.store, snoozed), null);
  assert.equal(activeWatches, 1);
  assert.equal(watchedHosts.length, 1);

  // Simulate remote SSH disconnect + transient read error: must NOT wake falsely.
  remoteAvailableFails = true;
  watchDisconnected?.();
  assert.equal(activeWatches, 0, "disconnected watch is no longer active");
  await waits.check();
  assert.equal(f.commands.length, 0);
  assert.equal(activeWatches, 1, "check re-establishes remote watch after disconnect");

  // Reconnect and clear only device lease: cache lease still blocks wake.
  remoteAvailableFails = false;
  remoteDeviceLeased = false;
  watchChanged?.();
  await waits.check();
  assert.equal(f.commands.length, 0);

  // Clear cache lease and emit remote watch event -> wakes ONCE and tears down watcher.
  const accepted = once(f.dispatched, "accepted", { signal: AbortSignal.timeout(2500) });
  remoteCacheLeased = false;
  watchChanged?.();
  await accepted;
  await waits.check();
  assert.equal(f.commands.length, 1);
  assert.equal(activeWatches, 0, "watcher closes once no QA waits remain");
  assert.equal(actingFor(f.chat.store, {
    environmentId: "env", threadId: f.worker.thread.id, runId: "accepted",
  })?.originId, "request");
});

test("project bot registers QA wait via tot_project_qa_wait and cannot manually release it", async t => {
  const f = fixture(t);
  mkdirSync(f.deviceLease);
  const botProjection = nativeProjection({
    thread: nativeThread(f.parent.id, { activeProviderThreadId: "bot-provider" }),
    runs: [nativeRun("bot-run", f.parent.id, "running", { providerThreadId: "bot-provider" })],
  });
  botProjection.providerThreads = [{
    id: "bot-provider",
    providerInstanceId: "codex-one",
    providerSessionId: "bot-session",
    driver: "codex",
  } as never];
  const mcp = new NativeMcp(f.chat);
  // Swap in local lease fixture root for safe testing.
  Object.defineProperty(mcp, "workerWaits", { value: f.start() });
  const claims = {
    threadId: f.parent.id,
    providerInstanceId: "codex-one",
    runtimeProviderSessionId: "bot-session",
  };
  const result = await mcp.childCall(claims, projectQaWaitTool.name, {
    threadId: f.worker.thread.id,
    runId: f.worker.runs[0]!.id,
    host: "local",
    deviceId: f.dependency.deviceId,
    cacheKey: f.dependency.cacheKey,
  }, { claims, projection: botProjection, assertCurrent: () => {} }) as { structuredContent?: { status: string } };
  assert.equal(result.structuredContent?.status, "waiting");
  // Manual checkout release cannot release a QA wait.
  await assert.rejects(
    mcp.workerWaits.record(f.parent, { ...f.args, action: "release" }, () => {}),
    /exact writer|does not share|Wait for/,
  );
  const accepted = once(f.dispatched, "accepted", { signal: AbortSignal.timeout(2500) });
  rmSync(f.deviceLease, { recursive: true });
  await accepted;
  assert.equal(f.commands.length, 1);
});

test("two workers waiting on the same QA leases wake one at a time without simultaneous collision", async t => {
  const f = fixture(t);
  mkdirSync(f.deviceLease);
  const secondThread = nativeThread("worker-2", {
    worktreePath: f.isolated,
    lineage: { parentThreadId: f.parent.id, rootThreadId: f.parent.id, relationshipToParent: "subagent" },
  });
  const secondPrior = nativeRun("worker-2-turn", secondThread.id, "completed", { delegatedTaskId: "task-2" });
  const secondWorker = nativeProjection({ thread: secondThread, runs: [secondPrior] });
  bindActingFor(f.chat.store, {
    originId: "request-2", dispatch: "original-2", route: "child",
    environmentId: "env", threadId: secondThread.id, runId: secondPrior.id, taskId: "task-2", projectId: "project",
  });

  const baseRequest = f.chat.rpc.request as (method: string, args: { threadId: string }) => unknown;
  f.chat.rpc.request = ((method: string, args: { threadId: string }) =>
    args.threadId === secondThread.id ? secondWorker : baseRequest(method, args)) as typeof f.chat.rpc.request;

  const wokenThreads: string[] = [];
  f.chat.command = ((command: ChatCommand) => {
    assert.equal(command.type, "message.dispatch");
    f.commands.push(command);
    wokenThreads.push(command.threadId);
    const target = command.threadId === secondThread.id ? secondWorker : f.worker;
    target.runs.push(nativeRun(`accepted-${wokenThreads.length}`, command.threadId, "running", {
      ordinal: 2, userMessageId: command.messageId, delegatedTaskId: `continued-${wokenThreads.length}`,
    }));
    f.dispatched.emit("accepted");
    return Promise.resolve({} as never);
  }) as typeof f.chat.command;

  const waits = f.start();
  await waits.recordQaWait(f.parent, f.qaWait, () => {});
  await waits.recordQaWait(f.parent, {
    threadId: secondThread.id, runId: secondPrior.id, dependency: f.dependency,
  }, () => {});
  await waits.check();
  assert.equal(wokenThreads.length, 0);

  // Release the lease: only the first worker wakes in this sweep.
  const firstWake = once(f.dispatched, "accepted", { signal: AbortSignal.timeout(2500) });
  rmSync(f.deviceLease, { recursive: true });
  await firstWake;
  await waits.check();
  assert.deepEqual(wokenThreads, [f.worker.thread.id]);

  // When the first worker finishes without taking the lease, onThreadChanged wakes the second worker.
  f.worker.runs[1] = { ...f.worker.runs[1]!, status: "completed", completedAt: f.worker.runs[1]!.startedAt };
  waits.onThreadChanged(f.worker.thread.id);
  await waits.check();
  assert.deepEqual(wokenThreads, [f.worker.thread.id, secondThread.id]);
});
