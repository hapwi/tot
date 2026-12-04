import { T3 } from "../src/t3.ts";
import type { T3ToolName, T3ToolOutput } from "../src/shared/t3-contracts.ts";
import type { RouteInput } from "../src/shared/routing.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Store } from "../src/store.ts";
import { ProjectRouter } from "../src/project-routing.ts";
import { Engine } from "../src/engine.ts";
import { workerForCapability } from "../src/worker-capability.ts";

function fixture(t: test.TestContext, workspaceRoot = "/projects/client") {
  const dir = mkdtempSync(join(tmpdir(), "tot-routing-")),
    store = new Store(dir),
    calls: { name: string; args: Record<string, unknown> }[] = [];
  const work = {
    id: "current",
    project_id: "__workspace__",
    coordinator_id: "coordinator",
    thread_id: "coordinator",
    run_id: "coordinator-run",
    status: "running",
    request: "Fix a new client booking bug.",
    prompt: "",
    created_at: "2026-10-18",
    updated_at: "2026-10-18",
  };
  const prior = {
    ...work,
    id: "prior",
    status: "completed",
    request: "Admin CRM, delivered in PR 83.",
  };
  type Thread = Partial<T3ToolOutput<"t3_thread_read">["thread"]> & {
    threadId: string;
    recentRuns?: Partial<T3ToolOutput<"t3_thread_read">["recentRuns"][number]>[];
    manualMessage?: Partial<T3ToolOutput<"t3_thread_read">["items"][number]>;
  };
  const threads = new Map<string, Thread>([
    [
      "owner",
      {
        threadId: "owner",
        projectId: "project",
        latestRunId: "owner-run",
        status: "completed",
        settled: true,
        parentThreadId: null,
        runtimeMode: "approval-required",
      },
    ],
    [
      "coordinator",
      {
        threadId: "coordinator",
        latestRunId: "coordinator-run",
        activeRunId: "coordinator-run",
        projectId: "project",
        runtimeMode: "approval-required",
        interactionMode: "default",
      },
    ],
  ]);
  store.put("work", work);
  store.put("work", prior);
  store.put("coordinators", {
    id: "coordinator",
    project_id: "project",
    title: "Coordinator",
    thread_id: "coordinator",
    selection: "{}",
  });
  store.set("discovery", { projects: [{ id: "project", workspaceRoot }] });
  for (const id of ["current", "prior"]) store.set(`work-environment:${id}`, "fixture");
  store.set("workers:prior", [
    {
      threadId: "owner",
      runId: "owner-run",
      projectId: "project",
      environmentId: "fixture",
      status: "completed",
    },
  ]);
  let failLaunch = false,
    prState = "merged",
    providers: unknown[] = [];
  const t3 = new T3(store);
  store.set("connection", { environmentId: "fixture", credentialId: "credential" });
  t.mock.method(t3, "call", async (name: T3ToolName, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "orchestrator_capabilities")
      return { runtimeMode: "approval-required", providers };
    if (name === "t3_project_read") return { id: "project", title: "Client", workspaceRoot };
    if (name === "t3_thread_read") {
      assert.ok(typeof args.threadId === "string");
      const thread = threads.get(args.threadId);
      assert.ok(thread);
      return {
        thread,
        recentRuns: thread.recentRuns ?? [],
        items: args.itemId && thread.manualMessage ? [thread.manualMessage] : [],
      };
    }
    if (name === "list_thread_pull_requests")
      return { pullRequests: [{ state: prState, number: 83 }] };
    if (name === "t3_thread_organize") {
      assert.ok(typeof args.threadId === "string");
      threads.get(args.threadId)!.settled = false;
      return {};
    }
    if (name === "t3_thread_launch") {
      if (failLaunch) throw new Error("Connection lost after acceptance");
      return { threadId: "fresh", runId: "fresh-run", projectId: "project", status: "running" };
    }
    if (name === "t3_thread_send")
      return { threadId: args.threadId, runId: "owner-run", status: "running" };
    throw new Error(name);
  });
  const router = new ProjectRouter(store, t3);
  const input: RouteInput = {
    workId: "current",
    coordinatorRunId: "coordinator-run",
    projectId: "project",
    workspaceRoot,
    contract: {
      version: 1,
      workId: "current",
      projectId: "project",
      workspaceRoot,
      goal: "Fix booking",
      scope: ["*"],
      constraints: ["Focused changes"],
      doneWhen: ["Booking regression checked"],
      requiredEvidence: { checks: "required" },
    },
    routeId: "routing-fixture-0001",
    intent: "new",
    workspaceStrategy: { type: "root" },
    title: "Booking fix",
    message: "Fix the new booking bug, with focused checks.",
  };
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    store,
    calls,
    router,
    t3,
    work,
    prior,
    input,
    threads,
    failLaunch() {
      failLaunch = true;
    },
    prState(value: string) {
      prState = value;
    },
    providers(value: unknown[]) {
      providers = value;
    },
  };
}
const mutations = (f: ReturnType<typeof fixture>) =>
  f.calls.filter((call: { name: string }) =>
    ["t3_thread_send", "t3_thread_launch", "t3_thread_organize"].includes(call.name),
  );
function unfinished(f: ReturnType<typeof fixture>) {
  f.store.put("work", { ...f.prior, status: "waiting_for_workers" });
  Object.assign(f.threads.get("owner")!, {
    status: "running",
    settled: false,
    activeRunId: "owner-run",
  });
  f.store.set("workers:prior", [{ ...f.store.get("workers:prior")![0], status: "running" }]);
}
const continuation = (f: ReturnType<typeof fixture>): RouteInput => ({
  ...f.input,
  intent: "continue",
  threadId: "owner",
  assignmentWorkId: "prior",
});

for (const status of ["blocked", "failed"]) {
  test(`${status} unfinished work retains its exact owner and rejects a duplicate launch`, async (t) => {
    const f = fixture(t);
    f.store.put("work", { ...f.prior, status });
    Object.assign(f.threads.get("owner")!, { status: "failed", settled: false, activeRunId: null });
    f.store.set("workers:prior", [{ ...f.store.get("workers:prior")![0], status: "failed" }]);
    await assert.rejects(
      f.router.dispatch({ ...f.input, assignmentWorkId: "prior" }),
      /unfinished or stopped/,
    );
    assert.equal(mutations(f).length, 0);
    await f.router.dispatch(continuation(f));
    assert.deepEqual(
      mutations(f).map((call) => [call.name, call.args.threadId, call.args.mode]),
      [["t3_thread_send", "owner", "auto"]],
    );
  });
}

test("blocked work cannot bypass settlement or an explicit user stop", async (t) => {
  const f = fixture(t);
  f.store.put("work", { ...f.prior, status: "blocked" });
  await assert.rejects(f.router.dispatch(continuation(f)), /historical/);
  Object.assign(f.threads.get("owner")!, { status: "failed", settled: false });
  f.store.set("stop:prior", { requestedAt: "2026-10-18" });
  await assert.rejects(f.router.dispatch(continuation(f)), /stopped/);
  assert.equal(mutations(f).length, 0);
});

test("settled completed CRM owner rejects reuse; new bug launches a correctly bound clean thread once", async (t) => {
  const f = fixture(t);
  await assert.rejects(f.router.dispatch(continuation(f)), /historical/);
  assert.equal(mutations(f).length, 0);
  const input = { ...f.input, assignmentWorkId: "prior" };
  assert.equal((await f.router.dispatch(input)).threadId, "fresh");
  assert.equal((await f.router.dispatch(input)).threadId, "fresh");
  const [launch] = mutations(f);
  assert.equal(mutations(f).length, 1);
  assert.equal(launch.name, "t3_thread_launch");
  assert.equal(launch.args.projectId, "project");
  assert.deepEqual(launch.args.workspaceStrategy, { type: "root" });
  assert.equal(launch.args.runtimeMode, "approval-required");
  assert.doesNotMatch(String(launch.args.message), /CRM|PR 83/);
  assert.ok(String(launch.args.message).startsWith(f.input.message));
  assert.deepEqual(
    f.store.get("project-route:current:routing-fixture-0001")?.contract,
    f.input.contract,
  );
  assert.equal(f.store.get("workers:current")![0].threadId, "fresh");
  assert.equal(f.threads.get("owner")!.settled, true);
});
test("related unfinished corrections use auto on the exact active owner, without restart", async (t) => {
  const f = fixture(t);
  unfinished(f);
  await f.router.dispatch(continuation(f));
  assert.deepEqual(
    mutations(f).map((call) => [call.name, call.args.threadId, call.args.mode]),
    [["t3_thread_send", "owner", "auto"]],
  );
});
test("completed parent turn with active child stays unfinished and cannot launch a replacement", async (t) => {
  const f = fixture(t);
  unfinished(f);
  Object.assign(f.threads.get("owner")!, { status: "completed", activeRunId: null });
  const child = {
    threadId: "child",
    runId: "child-run",
    projectId: "project",
    status: "running",
    delegatedFrom: { threadId: "owner", runId: "owner-run" },
  };
  f.store.set("workers:prior", [
    { ...f.store.get("workers:prior")![0], status: "completed" },
    child,
  ]);
  await assert.rejects(f.router.dispatch({ ...f.input, assignmentWorkId: "prior" }), /unfinished/);
  await f.router.dispatch(continuation(f));
  assert.equal(mutations(f).length, 1);
  assert.equal(mutations(f)[0].name, "t3_thread_send");
  assert.deepEqual(f.store.get("workers:prior")![1], child);
});
test("explicit exact-thread reopen is allowed, inference or a model boolean is rejected", async (t) => {
  const f = fixture(t);
  const forged = { ...continuation(f), intent: "reopen" as const, explicitReopen: true };
  await assert.rejects(f.router.dispatch(forged), /recorded user request/);
  f.store.put("work", { ...f.work, request: "Reopen owner and continue its original assignment." });
  await f.router.dispatch({ ...continuation(f), intent: "reopen" });
  assert.deepEqual(
    mutations(f).map((call) => call.name),
    ["t3_thread_organize", "t3_thread_send"],
  );
});
test("busy unrelated runs, stopped owners and stopped original assignments are protected", async (t) => {
  const f = fixture(t);
  unfinished(f);
  f.threads.get("owner")!.latestRunId = "independent-run";
  await assert.rejects(f.router.dispatch(continuation(f)), /moved to another run/);
  Object.assign(f.threads.get("owner")!, {
    latestRunId: "owner-run",
    status: "interrupted",
    activeRunId: null,
  });
  await assert.rejects(f.router.dispatch(continuation(f)), /stopped/);
  f.store.put("work", { ...f.prior, status: "cancelled" });
  await assert.rejects(
    f.router.dispatch({ ...f.input, assignmentWorkId: "prior" }),
    /unfinished or stopped/,
  );
  assert.equal(mutations(f).length, 0);
});
test("shipping reviewed open work can retain its owner; merged historical PR lineage cannot", async (t) => {
  const f = fixture(t);
  f.threads.get("owner")!.settled = false;
  f.store.put("work", { ...f.work, request: "Ship the reviewed work." });
  const input: RouteInput = { ...continuation(f), purpose: "shipment" };
  await assert.rejects(f.router.dispatch(input), /historical/);
  assert.equal(mutations(f).length, 0);
  f.prState("open");
  await f.router.dispatch(input);
  assert.equal(f.store.get("release-required:current"), true);
  assert.equal(mutations(f)[0].name, "t3_thread_send");
});
test("root mismatch and a stale coordinator cannot dispatch; uncertain launch never retries", async (t) => {
  const f = fixture(t);
  await assert.rejects(
    f.router.dispatch({ ...f.input, workspaceRoot: "/scratch" }),
    /root binding changed/,
  );
  f.threads.get("coordinator")!.activeRunId = "other-run";
  await assert.rejects(f.router.dispatch(f.input), /no longer the live run/);
  f.threads.get("coordinator")!.activeRunId = "coordinator-run";
  f.failLaunch();
  await assert.rejects(f.router.dispatch(f.input), /Connection lost/);
  await assert.rejects(f.router.dispatch(f.input), /acceptance is uncertain/);
  await assert.rejects(
    f.router.dispatch({ ...f.input, routeId: "routing-fixture-0002" }),
    /uncertain acceptance/,
  );
  assert.equal(mutations(f).length, 1);
});
test("a thread id returned before identity or bookkeeping fails stays uncertain and is not launched again", async (t) => {
  const saved = (f: ReturnType<typeof fixture>) =>
    f.store.get("project-route:current:routing-fixture-0001");
  const blocked = async (f: ReturnType<typeof fixture>) => {
    const receipt = saved(f);
    assert.equal(receipt?.phase, "uncertain");
    assert.equal(receipt?.threadId, "fresh");
    assert.equal(receipt?.accepted?.threadId, "fresh");
    assert.equal(
      (f.store.get("workers:current") ?? []).some((worker) => worker.threadId === "fresh"),
      false,
    );
    await assert.rejects(f.router.dispatch(f.input), /acceptance is uncertain/);
    await assert.rejects(
      f.router.dispatch({ ...f.input, routeId: "routing-fixture-0002" }),
      /uncertain acceptance/,
    );
    assert.equal(mutations(f).filter((call) => call.name === "t3_thread_launch").length, 1);
  };
  const mismatched = fixture(t);
  const call = mismatched.t3.call;
  t.mock.method(mismatched.t3, "call", async (name: T3ToolName, args: Record<string, unknown>) => {
    const result = await call(name, args);
    if (name === "t3_thread_launch")
      return Object.assign({}, result, { projectId: "other-project" });
    return result;
  });
  await assert.rejects(mismatched.router.dispatch(mismatched.input), /different routing identity/);
  await blocked(mismatched);

  const booked = fixture(t);
  const set = booked.store.set.bind(booked.store);
  t.mock.method(booked.store, "set", (key: string, value: unknown) => {
    if (
      key === "workers:current" &&
      booked.calls.some((entry) => entry.name === "t3_thread_launch")
    )
      throw new Error("owner bookkeeping failed");
    return set(key, value);
  });
  await assert.rejects(booked.router.dispatch(booked.input), /owner bookkeeping failed/);
  await blocked(booked);
});
test("the existing guidance dispatch rejects a settled project owner before sending", async (t) => {
  const f = fixture(t);
  f.store.set("workers:current", [{ ...f.store.get("workers:prior")![0], status: "running" }]);
  f.store.set("guidance:guidance-fixture-0001", {
    credential: "credential",
    workId: "current",
    text: "Fix this too.",
  });
  f.store.put("messages", {
    id: "guidance-fixture-0001",
    role: "user",
    text: "Fix this too.",
    work_id: "current",
    project_id: "__workspace__",
    created_at: "2026-10-18",
  });
  const engine = new Engine(f.store, f.t3);
  engine.stopped = true;
  await assert.rejects(engine.deliverGuidance("current"), /historical/);
  assert.equal(mutations(f).length, 0);
});

test("guidance to an unfinished tracked child remains supported without relaunching its parent", async (t) => {
  const f = fixture(t);
  unfinished(f);
  f.store.set(
    "workers:current",
    f.store
      .get("workers:prior")!
      .map((worker) => ({ ...worker, delegatedFrom: { threadId: "parent", runId: "parent-run" } })),
  );
  f.threads.get("owner")!.parentThreadId = "parent";
  f.store.set("guidance:guidance-child-00001", {
    credential: "credential",
    workId: "current",
    text: "Keep this change scoped.",
  });
  f.store.put("messages", {
    id: "guidance-child-00001",
    role: "user",
    text: "Keep this change scoped.",
    work_id: "current",
    project_id: "__workspace__",
    created_at: "2026-10-18",
  });
  const engine = new Engine(f.store, f.t3);
  engine.stopped = true;
  await engine.deliverGuidance("current");
  assert.equal(mutations(f).length, 1);
  assert.equal(mutations(f)[0].args.mode, "steer");
});

test("continuation chooses the exact latest tracked run and preserves the permission ceiling", async (t) => {
  const f = fixture(t);
  unfinished(f);
  f.store.set("workers:prior", [
    { ...f.store.get("workers:prior")![0], runId: "older-run" },
    ...f.store.get("workers:prior", []),
  ]);
  f.threads.get("owner")!.runtimeMode = "full-access";
  await assert.rejects(f.router.dispatch(continuation(f)), /expand.*permissions/);
  assert.equal(mutations(f).length, 0);
  f.threads.get("owner")!.runtimeMode = "approval-required";
  await f.router.dispatch(continuation(f));
  assert.equal(mutations(f)[0].args.threadId, "owner");
});

test("an active coordinator can route while a later follow-up is queued", async (t) => {
  const f = fixture(t);
  Object.assign(f.threads.get("coordinator")!, {
    activeRunId: "coordinator-run",
    latestRunId: "queued-follow-up",
  });
  await f.router.dispatch(f.input);
  assert.equal(mutations(f).length, 1);
  assert.equal(mutations(f)[0].name, "t3_thread_launch");
});
test("a different active coordinator rejects a stale caller even when latest matches", async (t) => {
  const f = fixture(t);
  Object.assign(f.threads.get("coordinator")!, {
    activeRunId: "other-active-run",
    latestRunId: "coordinator-run",
  });
  await assert.rejects(f.router.dispatch(f.input), /no longer the live run/);
  assert.equal(mutations(f).length, 0);
});

function manualContinuation(f: ReturnType<typeof fixture>): RouteInput {
  f.store.put("work", { ...f.work, request: "I restarted the thread myself with Claude." });
  f.store.put("work", { ...f.prior, status: "blocked" });
  Object.assign(f.threads.get("owner")!, {
    latestRunId: "manual-run",
    activeRunId: "manual-run",
    status: "running",
    settled: false,
    recentRuns: [
      { runId: "owner-run", status: "failed" },
      { runId: "manual-run", status: "running" },
    ],
    manualMessage: {
      itemId: "user-retry-message",
      runId: "manual-run",
      createdBy: "user",
      creationSource: "web",
      type: "user_message",
    },
  });
  f.store.set("workers:prior", [{ ...f.store.get("workers:prior")![0], status: "failed" }]);
  return {
    ...continuation(f),
    manualContinuation: { runId: "manual-run", itemId: "user-retry-message" },
  };
}

test("a verified user retry updates the exact unfinished assignment without dispatching again", async (t) => {
  const f = fixture(t),
    input = manualContinuation(f);
  const accepted = await f.router.dispatch(input);
  assert.equal(accepted.runId, "manual-run");
  assert.equal(accepted.delivery, "observed-user-continuation");
  assert.equal(mutations(f).length, 0);
  assert.equal(f.store.get("workers:prior")![0].runId, "manual-run");
  assert.equal(f.store.all("work", "id=?", "prior")[0].status, "waiting_for_workers");
  assert.deepEqual(await f.router.dispatch(input), accepted);
  assert.equal(mutations(f).length, 0);
});
test("a model flag cannot grant manual retry authority or adopt an agent-created message", async (t) => {
  const f = fixture(t),
    input = manualContinuation(f);
  f.store.put("work", f.work);
  await assert.rejects(f.router.dispatch(input), /recorded user restart/);
  f.store.put("work", { ...f.work, request: "I restarted the thread myself." });
  f.threads.get("owner")!.manualMessage!.createdBy = "agent";
  await assert.rejects(f.router.dispatch(input), /could not be verified/);
  assert.equal(mutations(f).length, 0);
});
test("manual retry tracking rejects unrelated runs and preserves user stops and settlement", async (t) => {
  const f = fixture(t),
    input = manualContinuation(f);
  await assert.rejects(
    f.router.dispatch({
      ...input,
      manualContinuation: { ...input.manualContinuation!, runId: "unrelated-run" },
    }),
    /could not be verified/,
  );
  f.threads.get("owner")!.settled = true;
  await assert.rejects(f.router.dispatch(input), /historical/);
  f.threads.get("owner")!.settled = false;
  f.store.set("stopped-run:owner-run", true);
  await assert.rejects(f.router.dispatch(input), /Explicitly stopped/);
  assert.equal(mutations(f).length, 0);
});
test("a stop arriving during manual retry verification prevents tracking changes", async (t) => {
  const f = fixture(t),
    input = manualContinuation(f),
    call = f.t3.call;
  t.mock.method(f.t3, "call", async (name: T3ToolName, args: Record<string, unknown>) => {
    const result = await call(name, args);
    if (name === "t3_thread_read" && args.threadId === "coordinator")
      f.store.set("stop:prior", true);
    return result;
  });
  await assert.rejects(f.router.dispatch(input), /stopped during routing/);
  assert.equal(f.store.get("workers:prior")![0].runId, "owner-run");
  assert.equal(mutations(f).length, 0);
});

test("routing rejects missing, foreign and malformed contracts before any T3 mutation", async (t) => {
  const f = fixture(t);
  for (const contract of [
    undefined,
    { ...f.input.contract, workId: "foreign" },
    { ...f.input.contract, workspaceRoot: "/scratch" },
    { ...f.input.contract, doneWhen: [] },
    { ...f.input.contract, requiredEvidence: { checks: "not-applicable" } },
    { ...f.input.contract, requiredEvidence: { checks: "required", commands: ["test\nreplay"] } },
    { ...f.input.contract, requiredEvidence: { checks: "required", commands: [] } },
    {
      ...f.input.contract,
      requiredEvidence: { checks: "not-applicable", reason: "Read-only", commands: ["test"] },
    },
    { ...f.input.contract, scope: ["../other"] },
  ]) {
    await assert.rejects(
      f.router.dispatch({ ...f.input, contract } as RouteInput),
      /task contract/,
    );
    assert.equal(mutations(f).length, 0);
    assert.equal(f.store.get("project-route:current:routing-fixture-0001"), null);
  }
  await assert.rejects(
    f.router.dispatch({ ...f.input, contract: { ...f.input.contract, scope: ["src/a.ts"] } }),
    /reserved writer files/,
  );
  assert.equal(mutations(f).length, 0);
  assert.equal((await f.router.dispatch(f.input)).threadId, "fresh");
});

test("HTTP-routed workers can report through their exact accepted capability", async (t) => {
  const f = fixture(t);
  f.store.set("connection", { ...f.store.get("connection")!, endpoint: "http://127.0.0.1:3773" });
  f.store.set("worker-gateway-seen", { at: "2026-10-25" });
  await f.router.dispatch(f.input);
  const launch = mutations(f)[0];
  const token = String(launch.args.message).match(/capability (totcap_[\w-]+)/)?.[1];
  assert.ok(token);
  assert.equal(workerForCapability(f.store, "fixture", token, "fresh").workId, "current");
  assert.throws(
    () => workerForCapability(f.store, "fixture", token, "owner"),
    /not this assignment/,
  );
});

test("a local gateway observation does not advertise private reporting to remote routed workers", async (t) => {
  const f = fixture(t);
  f.store.set("connection", { ...f.store.get("connection")!, endpoint: "https://peer.example" });
  f.store.set("worker-gateway-seen", { at: "2026-10-25" });
  f.store.set("worker-transport", {
    phase: "listening",
    reportUrl: "http://127.0.0.1:43210/report",
  } as never);
  await f.router.dispatch(f.input);
  const message = String(mutations(f)[0].args.message);
  assert.doesNotMatch(message, /totcap_|tot_report|127\.0\.0\.1/);
  assert.match(message, /native completion and final reply/);
});

test("closed task identities and worker threads cannot be reused, while new requests launch fresh", async (t) => {
  const f = fixture(t);
  f.store.set("task-closed:prior", { taskId: "prior", recordedAt: "now" });
  f.store.set("closed-worker:regular:owner", { taskId: "prior" });
  await assert.rejects(f.router.dispatch({ ...f.input, assignmentWorkId: "prior" }), /closed out/);
  await f.router.dispatch(f.input);
  assert.equal(mutations(f)[0].name, "t3_thread_launch");
});

test("an explicit old thread reference cannot reopen closed worker history", async (t) => {
  const f = fixture(t);
  f.store.set(`closed-worker:${f.t3.connection()!.environmentId}:owner`, { taskId: "prior" });
  await assert.rejects(f.router.dispatch(continuation(f)), /closed out/);
  assert.equal(mutations(f).length, 0);
});

test("Tot-owned local source launches in the original folder without requiring Git", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tot-local-source-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "keyboard.swift"), "existing app source");
  const f = fixture(t, root);
  f.store.set("connection", { ...f.store.get("connection")!, owner: "tot" });
  const input = { ...f.input, workspaceStrategy: undefined };
  await f.router.dispatch(input);
  const launch = f.calls.find((call) => call.name === "t3_thread_launch");
  assert.ok(launch);
  assert.deepEqual(launch.args.workspaceStrategy, { type: "root" });
});

const effortCatalog = [
  {
    providerInstanceId: "codex",
    enabled: true,
    models: [
      {
        id: "gpt-5",
        options: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            type: "select",
            currentValue: "medium",
            options: [{ id: "low" }, { id: "medium", isDefault: true }, { id: "high" }],
          },
        ],
      },
    ],
  },
];
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

test("a launch that omits its model uses the saved supported selection and effort", async (t) => {
  const launched = async (options: Record<string, unknown>) => {
    const f = fixture(t);
    f.providers(effortCatalog);
    f.store.set("selection", { providerId: "codex", modelId: "gpt-5", options });
    await f.router.dispatch(f.input);
    return f.calls.find((call) => call.name === "t3_thread_launch")!.args.modelSelection;
  };
  assert.deepEqual(await launched({ reasoningEffort: "low" }), {
    instanceId: "codex",
    model: "gpt-5",
    options: [{ id: "reasoningEffort", value: "low" }],
  });
  // An unsupported saved effort falls back to High when the model offers it.
  assert.deepEqual(await launched({ reasoningEffort: "xhigh" }), {
    instanceId: "codex",
    model: "gpt-5",
    options: [{ id: "reasoningEffort", value: "high" }],
  });
});

test("pre-upgrade accepted and uncertain route receipts replay, but a changed explicit effort is new work", async (t) => {
  const explicit = (f: ReturnType<typeof fixture>) => ({
    ...f.input,
    modelSelection: {
      instanceId: "codex",
      model: "gpt-5",
      options: [{ id: "reasoningEffort", value: "high" }],
    },
  });
  for (const phase of ["accepted", "dispatching"]) {
    const f = fixture(t);
    f.providers(effortCatalog);
    f.store.set("selection", { providerId: "codex", modelId: "gpt-5", options: {} });
    const accepted = { threadId: "old", runId: "old-run", projectId: "project", status: "running" };
    f.store.set("project-route:current:routing-fixture-0001", {
      fingerprint: sha(f.input),
      intent: "new",
      projectId: "project",
      assignmentWorkId: "current",
      environmentId: "fixture",
      phase,
      ...(phase === "accepted" ? { accepted } : {}),
      createdAt: "2026-11-01",
    } as never);
    if (phase === "accepted") assert.deepEqual(await f.router.dispatch(f.input), accepted);
    else await assert.rejects(f.router.dispatch(f.input), /acceptance is uncertain/);
    await assert.rejects(f.router.dispatch(explicit(f)), /another routing decision/);
    assert.equal(mutations(f).length, 0);
  }
});

test("an explicit route to a similarly named project is refused before dispatch", async (t) => {
  const named = (request: string, project_id = "__workspace__") => {
    const f = fixture(t, "/home/user/github/yogi-tot-checker");
    f.store.set("discovery", {
      projects: [
        {
          id: "project",
          title: "yogi-tot-checker",
          workspaceRoot: "/home/user/github/yogi-tot-checker",
          repositoryIdentity: { canonicalKey: "github.com/firecrawl/yoji" },
        },
        { id: "client", title: "Client Portal", workspaceRoot: "/home/user/github/client-portal" },
      ],
    });
    f.store.put("work", { ...f.work, project_id, request });
    return f;
  };
  const sibling = "Check the open PR in T3 Tot Checker and hand it to an agent.";
  for (const [request, refusal] of [
    [sibling, /"t3 tot checker".*not yogi-tot-checker.*No project work was routed/s],
    [
      "Review https://github.com/pingdotgg/t3code/pull/12",
      /references github\.com\/pingdotgg\/t3code/,
    ],
    ["Fix the client portal booking bug.", /names Client Portal, not yogi-tot-checker/],
  ] as const) {
    const f = named(request);
    await assert.rejects(f.router.dispatch(f.input), refusal);
    assert.deepEqual(f.calls, []);
  }
  // An exactly named destination, a cross-repository comparison and the user's selected project route.
  for (const f of [
    named("Port the T3 Tot Checker sidebar into yogi-tot-checker."),
    named("Compare https://github.com/pingdotgg/t3code/pull/12 with the yogi tot checker sidebar."),
    named(sibling, "project"),
  ]) {
    await f.router.dispatch(f.input);
    assert.equal(mutations(f).at(-1)?.name, "t3_thread_launch");
  }
  // A follow-up to the accepted owner keeps that owner's project.
  const f = named(sibling);
  unfinished(f);
  await f.router.dispatch(continuation(f));
  assert.equal(mutations(f).at(-1)?.name, "t3_thread_send");
});
