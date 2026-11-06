import { Store } from "../src/store.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import {
  RoutineScheduler,
  nextRoutineAt,
  type RoutineRun,
  type RoutineRunner,
  type Routine,
} from "../src/routines.ts";
import { RoutineChatRunner } from "../src/chat/routines.ts";
import { WorkerMcp } from "../src/chat/worker-mcp.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-routines-"));
  let store = new Store(directory),
    at = Date.parse("2026-10-21T15:59:00Z"),
    ready = true;
  const calls: RoutineRun[] = [],
    states = new Map<string, RoutineRun["status"]>();
  const runner: RoutineRunner = {
    ready: () => ready,
    start: async (run) => {
      calls.push(run);
      states.set(run.id, "running");
    },
    inspect: (run) => ({ status: states.get(run.id) ?? "pending", error: null }),
  };
  let scheduler = new RoutineScheduler(store, runner, () => at);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const input = {
    action: "create",
    clientRequestId: "morning-overview",
    title: "Morning overview",
    prompt:
      "Review Tot's recent work and open tasks; inspect T3 as needed, then report in Tot chat.",
    timeZone: "America/Phoenix",
    schedule: { type: "fixed_time", timeOfDay: "09:00" },
  };
  return {
    get store() {
      return store;
    },
    get scheduler() {
      return scheduler;
    },
    input,
    calls,
    states,
    now: (value: string) => (at = Date.parse(value)),
    ready: (value: boolean) => (ready = value),
    create: () => scheduler.command(input, "user-source") as Routine,
    reopen: () => {
      store.close();
      store = new Store(directory);
      scheduler = new RoutineScheduler(store, runner, () => at);
    },
  };
}

test("Tot owns durable schedules and idempotent create identities without T3 projects", (t) => {
  const f = fixture(t),
    routine = f.create();
  assert.equal(routine.nextRunAt, "2026-10-21T16:00:00.000Z");
  assert.equal(f.create().id, routine.id);
  assert.throws(
    () => f.scheduler.command({ ...f.input, prompt: "Different scope" }, "user-source"),
    /different content/,
  );
  f.reopen();
  assert.equal(f.scheduler.view().owner, "tot");
  assert.equal(f.scheduler.view().routines[0]?.id, routine.id);
  assert.equal(f.scheduler.view().routines[0]?.timeZone, "America/Phoenix");
  assert.deepEqual(f.store.get("discovery"), null);
});

test("unchanged running routine polls perform no writes or client invalidations", async (t) => {
  const f = fixture(t);
  f.create();
  f.now("2026-10-21T16:00:00Z");
  await f.scheduler.tick();
  const revision = f.store.readRevision;
  const writes = f.store.db.prepare("SELECT total_changes() AS total").get()!.total;
  for (let i = 0; i < 20; i++) await f.scheduler.tick();
  assert.equal(f.store.readRevision, revision);
  assert.equal(f.store.db.prepare("SELECT total_changes() AS total").get()!.total, writes);
  assert.equal(f.calls.length, 1);
});

test("daily and weekday schedules follow timezone changes and avoid repeated fall-back hours", () => {
  assert.equal(
    nextRoutineAt(
      { type: "fixed_time", timeOfDay: "09:00" },
      "America/New_York",
      Date.parse("2026-03-07T15:00:00Z"),
    ),
    "2026-03-08T13:00:00.000Z",
  );
  assert.equal(
    nextRoutineAt(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      "America/Phoenix",
      Date.parse("2026-10-23T17:00:00Z"),
    ),
    "2026-10-26T16:00:00.000Z",
  );
  assert.equal(
    nextRoutineAt(
      { type: "fixed_time", timeOfDay: "01:30" },
      "America/New_York",
      Date.parse("2026-11-01T05:30:00Z"),
      "2026-11-01T05:30:00Z",
    ),
    "2026-11-02T06:30:00.000Z",
  );
});

test("busy conversations wait within the fixed-time grace and accepted runs never repeat after restart", async (t) => {
  const f = fixture(t);
  f.create();
  f.ready(false);
  f.now("2026-10-21T16:05:00Z");
  await f.scheduler.tick();
  assert.equal(f.calls.length, 0);
  assert.equal(f.scheduler.history().length, 1);
  f.ready(true);
  await Promise.all([f.scheduler.tick(), f.scheduler.tick()]);
  assert.equal(f.calls.length, 1);
  f.reopen();
  await f.scheduler.tick();
  assert.equal(f.calls.length, 1);
  f.states.set(f.calls[0]!.id, "succeeded");
  await f.scheduler.tick();
  assert.equal(f.scheduler.view().routines[0]?.lastRunStatus, "succeeded");
  assert.equal(f.scheduler.view().routines[0]?.nextRunAt, "2026-10-22T16:00:00.000Z");
});

test("uncertain acceptance is retained rather than dispatched again", async (t) => {
  const f = fixture(t);
  f.create();
  f.now("2026-10-21T16:00:00Z");
  await f.scheduler.tick();
  f.states.set(f.calls[0]!.id, "unconfirmed");
  f.reopen();
  await f.scheduler.tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.scheduler.history()[0]?.status, "unconfirmed");
});

test("like T3, stale fixed-time occurrences are recorded as skipped without a late dispatch", async (t) => {
  const f = fixture(t);
  f.create();
  f.now("2026-10-24T17:00:00Z");
  await f.scheduler.tick();
  assert.equal(f.calls.length, 0);
  assert.equal(f.scheduler.history()[0]?.status, "skipped");
  assert.equal(f.scheduler.view().routines[0]?.nextRunAt, "2026-10-25T16:00:00.000Z");
  f.reopen();
  await f.scheduler.tick();
  assert.equal(f.scheduler.history().length, 1);
});

test("a fixed-time occurrence waiting for chat is skipped when its grace expires", async (t) => {
  const f = fixture(t);
  f.create();
  f.ready(false);
  f.now("2026-10-21T16:00:00Z");
  await f.scheduler.tick();
  assert.equal(f.scheduler.history()[0]?.status, "pending");
  f.now("2026-10-21T16:11:00Z");
  f.ready(true);
  await f.scheduler.tick();
  assert.equal(f.calls.length, 0);
  assert.equal(f.scheduler.history()[0]?.status, "skipped");
});

test("unchanged enable and title edits preserve cadence; intervals wait after completion", async (t) => {
  const f = fixture(t);
  const routine = f.scheduler.command(
    { ...f.input, schedule: { type: "interval", everyMs: 60000 } },
    "user-source",
  ) as Routine;
  f.now("2026-10-21T15:59:30Z");
  f.scheduler.command({ action: "resume", id: routine.id }, "user-source");
  f.scheduler.command(
    { action: "update", id: routine.id, title: "Renamed overview" },
    "user-source",
  );
  assert.equal(f.scheduler.view().routines[0]?.nextRunAt, "2026-10-21T16:00:00.000Z");
  f.now("2026-10-21T16:00:00Z");
  await f.scheduler.tick();
  f.now("2026-10-21T16:05:00Z");
  f.states.set(f.calls[0]!.id, "succeeded");
  await f.scheduler.tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.scheduler.view().routines[0]?.nextRunAt, "2026-10-21T16:06:00.000Z");
});

test("pause, updates, resume and deletion are Tot-local and keep history", async (t) => {
  const f = fixture(t),
    routine = f.create();
  f.scheduler.command({ action: "pause", id: routine.id }, "user-source");
  f.now("2026-10-22T17:00:00Z");
  await f.scheduler.tick();
  assert.equal(f.calls.length, 0);
  f.scheduler.command(
    { action: "update", id: routine.id, schedule: { type: "interval", everyMs: 60000 } },
    "user-source",
  );
  f.scheduler.command({ action: "resume", id: routine.id }, "user-source");
  assert.equal(f.scheduler.view().routines[0]?.nextRunAt, "2026-10-22T17:01:00.000Z");
  f.now("2026-10-22T17:01:00Z");
  await f.scheduler.tick();
  f.scheduler.command({ action: "delete", id: routine.id }, "user-source");
  assert.equal(f.scheduler.view().routines.length, 0);
  assert.equal(f.scheduler.history(routine.id).length, 1);
  f.states.set(f.calls[0]!.id, "succeeded");
  await f.scheduler.tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.scheduler.history(routine.id)[0]?.status, "succeeded");
});

test("invalid schedules and zones never create a routine", (t) => {
  const f = fixture(t);
  for (const schedule of [
    { type: "webhook" },
    { type: "interval", everyMs: 1 },
    { type: "fixed_time", timeOfDay: "25:00" },
    { type: "fixed_time", timeOfDay: "09:00", weekdays: [8] },
  ])
    assert.throws(() => f.scheduler.command({ ...f.input, schedule }, "user-source"));
  assert.throws(() => f.scheduler.command({ ...f.input, timeZone: "not/a-zone" }, "user-source"));
  assert.equal(f.scheduler.view().routines.length, 0);
});

test("Tot's worker gateway hides and rejects regular-T3 scheduling tools", async () => {
  const worker = {
    connection: () => ({ environmentId: "regular", credentialId: "credential" }),
    rpc: async () => ({
      tools: [
        { name: "schedule_task" },
        { name: "list_scheduled_tasks" },
        { name: "cancel_scheduled_task" },
        { name: "t3_thread_read" },
      ],
    }),
  };
  const gateway = new WorkerMcp({ worker } as unknown as T3ChatCoordinator);
  assert.deepEqual(
    (await gateway.tools()).map((tool) => tool.name),
    ["t3_thread_read"],
  );
  await assert.rejects(
    gateway.call({ workId: "work", coordinatorRunId: "run" }, "schedule_task", {}),
    /tot_routine/,
  );
});

test("routine dispatch uses a Tot system control and the existing journal, never a T3 scheduled task", async (t) => {
  const f = fixture(t),
    routine = f.create();
  const run: RoutineRun = {
    id: "routine-run-fixture",
    routineId: routine.id,
    title: routine.title,
    prompt: routine.prompt,
    timeZone: routine.timeZone,
    scheduledFor: routine.nextRunAt!,
    status: "pending",
    error: null,
  };
  const session = {
    id: "tot-session",
    state: "idle",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "tot-chat",
  };
  let event: unknown,
    dispatched = 0;
  const chat = {
    store: f.store,
    synchronized: true,
    active: () => true,
    session: () => session,
    requireSession: () => session,
    blockingPending: () => [],
    work: (id: string) => f.store.all("work", "id=?", id)[0] ?? null,
    dispatch: async (_work: unknown, batch: unknown[]) => {
      event = batch[0];
      dispatched++;
    },
  } as unknown as T3ChatCoordinator;
  const runner = new RoutineChatRunner(chat);
  await runner.start(run);
  assert.equal(dispatched, 1);
  assert.equal(f.store.get(`work-kind:${run.id}`), "routine-control");
  assert.equal(f.store.get(`work-source:${run.id}`)?.environmentId, "tot");
  assert.equal((event as { kind: string }).kind, "tot-routine");
  assert.equal(f.store.all("messages").length, 0);
});

test("pausing a busy routine cancels its unstarted occurrence instead of replaying it on resume", async (t) => {
  const f = fixture(t),
    routine = f.create();
  f.ready(false);
  f.now("2026-10-21T16:00:00Z");
  await f.scheduler.tick();
  f.scheduler.command({ action: "pause", id: routine.id }, "user-source");
  f.scheduler.command({ action: "resume", id: routine.id }, "user-source");
  f.ready(true);
  await f.scheduler.tick();
  assert.equal(f.calls.length, 0);
  assert.equal(f.scheduler.history()[0]?.status, "cancelled");
  assert.equal(f.scheduler.view().routines[0]?.nextRunAt, "2026-10-22T16:00:00.000Z");
});

test("routine changes require a genuine user instruction; system controls can only inspect routines", async (t) => {
  const { CoordinatorBase } = await import("../src/provider/coordinator-base.ts");
  const f = fixture(t);
  let verified = 0;
  const request = "Every day at 9 AM give me an overview.";
  const work = { id: "user-source", request, run_id: "accepted-run" };
  f.store.set("provider-input:input", { workId: work.id });
  const context = {
    store: f.store,
    routines: f.scheduler,
    session: () => ({ activeInputId: "input" }),
    work: () => work,
    source: () => ({
      assertCurrent() {},
      async verify() {
        verified++;
      },
    }),
  };
  const tool = (args: Record<string, unknown>) =>
    CoordinatorBase.prototype.tool.call(context as never, "session", "tot_routine", args);
  await assert.rejects(tool({ ...f.input, evidence: "invented authority" }), /current user's/);
  assert.equal(f.scheduler.view().routines.length, 0);
  await tool({ ...f.input, evidence: request });
  assert.equal(verified, 1);
  f.store.set(`work-kind:${work.id}`, "routine-control");
  await assert.rejects(
    tool({ action: "pause", id: f.scheduler.view().routines[0]!.id, evidence: request }),
    /current user's/,
  );
  assert.equal(((await tool({ action: "list" })) as { owner: string }).owner, "tot");
});

test("a routine's native dispatch is journaled as a Tot notification and uncertain sends are not replayed", async (t) => {
  const { T3ChatCoordinator } = await import("../src/chat/coordinator.ts");
  const f = fixture(t),
    routine = f.create();
  const run: RoutineRun = {
    id: "routine-journal-fixture",
    routineId: routine.id,
    title: routine.title,
    prompt: routine.prompt,
    timeZone: routine.timeZone,
    scheduledFor: routine.nextRunAt!,
    status: "pending",
    error: null,
  };
  let session = {
    id: "tot-session",
    state: "idle",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "tot-chat",
    activeInputId: null as string | null,
  };
  let sends = 0;
  const chat = {
    store: f.store,
    synchronized: true,
    active: () => true,
    session: () => session,
    requireSession: () => session,
    blockingPending: () => [],
    refreshInstructions: async () => {},
    notify() {},
    work: (id: string) => f.store.all("work", "id=?", id)[0] ?? null,
    saveSession: (next: typeof session) => (session = next),
    update: (id: string, fields: Record<string, unknown>) =>
      f.store.put("work", { ...f.store.all("work", "id=?", id)[0]!, ...fields }),
    command: async (command: Record<string, unknown>) => {
      sends++;
      assert.equal(command.createdBy, "agent");
      assert.equal(command.creationSource, "server");
      assert.match(String(command.text), /Tot scheduled routine: Morning overview/);
      assert.equal(
        (command.notification as { summary: string }).summary,
        "Tot routine: Morning overview",
      );
      const journal = f.store.get<{ command: { commandId: string } }>(
        `provider-input:${session.activeInputId}`,
      );
      assert.equal(journal?.command.commandId, command.commandId);
      throw new Error("Simulated lost acknowledgement");
    },
    dispatch(work: unknown, batch: unknown[]) {
      return T3ChatCoordinator.prototype.send.call(
        this as never,
        session as never,
        work as never,
        batch,
      );
    },
  } as unknown as T3ChatCoordinator;
  const runner = new RoutineChatRunner(chat);
  await assert.rejects(runner.start(run), /lost acknowledgement/);
  assert.equal(runner.inspect(run).status, "unconfirmed");
  session = { ...session, state: "idle", activeInputId: null };
  await runner.start(run);
  assert.equal(sends, 1);
});

test("a persona-bound routine runs in the persona's thread, not Tot's", async (t) => {
  const f = fixture(t);
  const persona: RoutineRun[] = [];
  f.scheduler.personaExists = (id) => id === "fantasy-manager";
  f.scheduler.personaRunner = {
    ready: () => true,
    start: async (run) => void persona.push(run),
    inspect: (run) => ({ status: persona.includes(run) || persona.some((item) => item.id === run.id) ? "running" : "pending", error: null }),
  };
  assert.throws(() => f.scheduler.command({ ...f.input, clientRequestId: "x", actAs: "nobody" }, "user-source"), /existing Act As persona/);
  const routine = f.scheduler.command({ ...f.input, actAs: "fantasy-manager" }, "user-source") as Routine;
  assert.equal(routine.actAs, "fantasy-manager");
  f.now("2026-10-21T16:00:30Z");
  await f.scheduler.tick();
  assert.equal(f.calls.length, 0);
  assert.equal(persona.length, 1);
  assert.equal(persona[0]!.actAs, "fantasy-manager");
  assert.equal(persona[0]!.sourceWorkId, "user-source", "scheduled browser work retains its requesting device source");
  const unbound = f.scheduler.command({ action: "update", id: routine.id, actAs: "", evidence: "x" }, "user-source") as Routine;
  assert.equal(unbound.actAs, undefined);
});

test("history snapshots include fresh outcomes without dispatching or changing saved runs", async (t) => {
  const f = fixture(t), routine = f.create();
  f.now("2026-10-21T16:00:00Z");
  await f.scheduler.tick();
  const run = f.scheduler.history(routine.id)[0]!;
  f.states.set(run.id, "failed");
  const writes = f.store.db.prepare("SELECT total_changes() AS total").get()!.total;
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const started = performance.now();
    const snapshot = f.scheduler.view(true);
    assert.equal(snapshot.histories?.[routine.id]?.[0]?.status, "failed");
    assert.equal(snapshot.routines[0]?.lastRunStatus, "failed");
    times.push(performance.now() - started);
  }
  assert.equal(f.calls.length, 1);
  assert.equal(f.store.db.prepare("SELECT total_changes() AS total").get()!.total, writes);
  assert.equal(JSON.parse(String(f.store.statement("SELECT value FROM tot_routine_runs WHERE id=?").get(run.id)!.value)).status, "running");
  assert.equal(f.scheduler.view().histories, undefined);
  t.diagnostic(`Read-only history snapshot timings (ms): ${times.map(n => n.toFixed(3)).join(", ")}`);
});

test("history stays bounded and retains cancelled, skipped and older terminal rows", (t) => {
  const f = fixture(t), routine = f.create();
  for (let i = 0; i < 25; i++) {
    const run: RoutineRun = {
      id: `historical-${i}`, routineId: routine.id, title: routine.title,
      prompt: routine.prompt, timeZone: routine.timeZone,
      scheduledFor: new Date(Date.parse("2026-09-01T16:00:00Z") + i * 86400000).toISOString(),
      status: i === 24 ? "cancelled" : i === 23 ? "skipped" : "succeeded", error: null,
    };
    f.store.statement("INSERT INTO tot_routine_runs VALUES (?,?,?,?)").run(run.id, routine.id, run.scheduledFor, JSON.stringify(run));
  }
  const rows = f.scheduler.view(true).histories![routine.id]!;
  assert.equal(rows.length, 20);
  assert.equal(rows[0]?.status, "cancelled");
  assert.equal(rows[1]?.status, "skipped");
  assert.equal(rows[2]?.status, "succeeded");
  assert.equal(f.store.statement("SELECT count(*) AS n FROM tot_routine_runs").get()!.n, 25);
  assert.equal(f.calls.length, 0);
});
