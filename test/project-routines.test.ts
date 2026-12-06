import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import {
  RoutineScheduler,
  type Routine,
  type RoutineRun,
  type RoutineProjectTarget,
} from "../src/routines.ts";
import { RoutineChatRunner } from "../src/chat/routines.ts";
import {
  assertProjectRoutineTarget,
  projectRoutineInspection,
} from "../src/chat/project-routines.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";

const target: RoutineProjectTarget = {
  projectId: "project",
  title: "Project",
  environmentId: "owned",
  workspaceRoot: "/project",
  runtimeMode: "approval-required",
  interactionMode: "plan",
};
function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-project-routines-"));
  const store = new Store(directory);
  let at = Date.parse("2026-11-12T10:00:00Z"),
    ready = true;
  const events: unknown[][] = [];
  const session = {
    id: "session",
    epoch: "epoch",
    backend: "tot-t3",
    environmentId: "owned",
    threadId: "tot",
    state: "idle",
  };
  const chat = {
    store,
    synchronized: true,
    active: () => true,
    session: () => session,
    requireSession: () => session,
    blockingPending: () => (ready ? [] : [{}]),
    work: (id: string) => store.all("work", "id=?", id)[0] ?? null,
    dispatch: async (_work: unknown, batch: unknown[]) => {
      events.push(batch);
      store.set("provider-input:worker-placeholder", { workId: "occurrence" });
    },
  } as unknown as T3ChatCoordinator;
  let live = target;
  let resolveProject = async () => live;
  const runner = new RoutineChatRunner(chat, () => resolveProject());
  const scheduler = new RoutineScheduler(store, runner, () => at);
  scheduler.liveProjectTarget = async (id) => {
    if (id !== live.projectId) throw new Error("Unregistered project");
    return live;
  };
  scheduler.personaExists = (id) => id === "planner";
  const input = {
    action: "create",
    clientRequestId: "job",
    title: "Project report",
    prompt: "Read the project and report its open issues. Do not edit files.",
    timeZone: "UTC",
    schedule: { type: "once", runAt: "2026-11-12T10:01:00Z" },
    projectId: "project",
  };
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    store,
    scheduler,
    runner,
    chat,
    session,
    input,
    events,
    due: () => {
      at = Date.parse("2026-11-12T10:01:00Z");
    },
    busy: () => {
      ready = false;
    },
    changeProject: (next: RoutineProjectTarget) => {
      live = next;
    },
    onResolveProject: (resolve: () => Promise<RoutineProjectTarget>) => {
      resolveProject = resolve;
    },
  };
}

test("project routine ownership is explicit, live-validated, exclusive and immutable for an occurrence", async (t) => {
  const f = fixture(t);
  const create = () => f.scheduler.prepareCommand(f.input, "scheduling-request");
  const routine = (await create())() as Routine;
  assert.equal(routine.projectId, "project");
  assert.deepEqual(routine.projectTarget, target);
  assert.equal(((await create())() as Routine).id, routine.id);
  assert.throws(() => f.scheduler.command(f.input, "other"), /registered local/);
  await assert.rejects(
    f.scheduler.prepareCommand({ ...f.input, projectId: "missing" }, "other"),
    /Unregistered project/,
  );
  await assert.rejects(
    f.scheduler.prepareCommand({ ...f.input, actAs: "planner" }, "other"),
    /never persona and project/,
  );
  f.busy();
  f.due();
  await f.scheduler.tick();
  const run = f.scheduler.history()[0]!;
  assert.deepEqual(run.projectTarget, target);
  f.scheduler.command(
    { action: "update", id: routine.id, projectId: "", actAs: "planner" },
    "change-request",
  );
  assert.equal(f.scheduler.history()[0]?.status, "cancelled");
  assert.deepEqual(
    run.projectTarget,
    target,
    "the original occurrence does not borrow the new owner",
  );
});

test("project intake uses a durable Tot occurrence and refuses a changed local project before dispatch", async (t) => {
  const f = fixture(t);
  (await f.scheduler.prepareCommand(f.input, "scheduling-request"))();
  f.due();
  f.changeProject({ ...target, workspaceRoot: "/different-folder" });
  await f.scheduler.tick();
  assert.equal(f.events.length, 0);
  assert.match(f.scheduler.history()[0]!.error!, /folder changed/);
  f.changeProject(target);
  await f.scheduler.tick();
  assert.equal(f.events.length, 1);
  const run = f.scheduler.history()[0]!;
  assert.equal((f.events[0]![0] as { projectId: string }).projectId, "project");
  assert.deepEqual(f.store.get<{ target?: unknown }>(`project-routine:${run.id}`)?.target, target);
  assert.equal(f.store.get(`work-kind:${run.id}`), "routine-control");
  f.store.put("work", { ...f.chat.work(run.id)!, status: "completed" });
  assert.equal(
    f.runner.inspect(run).status,
    "failed",
    "ending the intake turn does not complete a project occurrence",
  );
  await f.runner.start(run, () => true);
  assert.equal(f.events.length, 1, "a finished intake without a worker is not launched again");
});

test("a prepared project edit does not follow a routine reassigned to a persona", async (t) => {
  const f = fixture(t);
  const routine = (await f.scheduler.prepareCommand(f.input, "schedule"))() as Routine;
  const edit = await f.scheduler.prepareCommand(
    { action: "update", id: routine.id, title: "Changed title" },
    "project-request",
  );
  f.scheduler.command({ action: "update", id: routine.id, projectId: "", actAs: "planner" }, "reassign");
  assert.throws(edit, /routine owner changed/);
  assert.deepEqual(
    f.scheduler.list().map(({ title, actAs, projectId }) => [title, actAs, projectId]),
    [[f.input.title, "planner", undefined]],
  );
});

test("project routines only accept linked PR events from their saved project and environment", async (t) => {
  const f = fixture(t);
  const input = {
    ...f.input,
    schedule: { type: "event", event: "ci-failed", repository: "owner/repo", maxRunsPerDay: 1 },
  };
  const own = (await f.scheduler.prepareCommand(input, "project-request"))() as Routine;
  const shared = f.scheduler.command({ ...input, projectId: undefined }, "workspace-request") as Routine;
  const event = {
    id: "first",
    kind: "ci-failed" as const,
    repository: "owner/repo",
    taskId: "linked-task",
  };
  for (const wrongProject of [
    undefined,
    { projectId: "other", environmentId: "owned" },
    { projectId: "project", environmentId: "external" },
  ]) {
    f.scheduler.observe({ ...event, project: wrongProject });
    assert.deepEqual(f.scheduler.history(own.id), []);
  }
  assert.deepEqual(f.scheduler.history(shared.id).map(({ event }) => event?.id), ["first"]);
  const matching = {
    ...event, id: "matching", project: { projectId: "project", environmentId: "owned" },
  };
  f.scheduler.observe(matching);
  f.scheduler.observe(matching);
  assert.deepEqual(f.scheduler.history(own.id).map(({ status, event }) => [status, event?.id]), [
    ["pending", "matching"],
  ]);
});

test("a routine can be renamed while its saved project is unavailable without reauthorizing it", async (t) => {
  const f = fixture(t);
  const routine = (await f.scheduler.prepareCommand(f.input, "schedule"))() as Routine;
  f.scheduler.command({ action: "pause", id: routine.id }, "pause");
  f.changeProject({ ...target, projectId: "missing" });
  const rename = { action: "update", id: routine.id, title: "New report name" };
  const updated = (await f.scheduler.prepareCommand(rename, "rename"))() as Routine;
  assert.deepEqual(updated, { ...routine, title: rename.title, enabled: false, nextRunAt: null });
  await assert.rejects(
    f.scheduler.prepareCommand({ ...rename, prompt: "Do more work." }, "edit"),
    /Unregistered project/,
  );
  await assert.rejects(
    f.scheduler.prepareCommand({ action: "resume", id: routine.id }, "resume"),
    /Unregistered project/,
  );
});

test("pausing a project routine during project lookup prevents dispatch across scheduler recreation", async (t) => {
  const f = fixture(t);
  const routine = (await f.scheduler.prepareCommand(f.input, "schedule"))() as Routine;
  const lookup = Promise.withResolvers<RoutineProjectTarget>();
  const started = Promise.withResolvers<void>();
  f.onResolveProject(() => {
    started.resolve();
    return lookup.promise;
  });
  f.due();
  const tick = f.scheduler.tick();
  await started.promise;
  const [run] = f.scheduler.history(routine.id);
  f.scheduler.command({ action: "pause", id: routine.id }, "pause");
  lookup.resolve(target);
  await tick;
  const reopened = new RoutineScheduler(f.store, f.runner);
  await reopened.tick();
  assert.deepEqual({
    status: reopened.history(routine.id)[0]?.status,
    dispatches: f.events.length,
    intake: f.chat.work(run!.id),
  }, { status: "cancelled", dispatches: 0, intake: null });
});

test("project scope preserves the owned environment, folder, original stop and Plan/runtime ceilings", (t) => {
  const f = fixture(t);
  f.store.set("project-routine:occurrence", {
    occurrenceId: "occurrence",
    routineId: "routine",
    target,
  });
  const valid = {
    projectId: "project",
    environmentId: "owned",
    workspaceRoot: "/project",
    runtimeMode: "approval-required",
    interactionMode: "plan",
    owned: true,
  };
  assert.doesNotThrow(() => assertProjectRoutineTarget(f.store, "occurrence", valid));
  for (const override of [
    { projectId: "other" },
    { environmentId: "external" },
    { workspaceRoot: "/other" },
    { owned: false },
    { runtimeMode: "full-access" },
    { interactionMode: "default" },
  ])
    assert.throws(
      () => assertProjectRoutineTarget(f.store, "occurrence", { ...valid, ...override }),
      /scheduled occurrence|ceiling|Plan/,
    );
  f.store.set("work-source:result-control", { assignmentWorkId: "occurrence" } as never);
  f.store.set("stop:occurrence", true);
  assert.throws(() => assertProjectRoutineTarget(f.store, "result-control", valid), /unstopped/);
});

test("project run history follows exact canonical native worker acceptance and visible result, not intake completion", (t) => {
  const f = fixture(t);
  const run: RoutineRun = {
    id: "occurrence",
    routineId: "routine",
    title: "Report",
    prompt: "Inspect",
    timeZone: "UTC",
    scheduledFor: "2026-11-12T10:01:00Z",
    status: "running",
    error: null,
    projectId: "project",
    projectTarget: target,
  };
  const worker = {
    environmentId: "owned",
    projectId: "project",
    threadId: "worker",
    runId: "worker-run",
    status: "running",
    routingReceipt: "native-mcp:occurrence",
  };
  f.store.set("workers:occurrence", [worker]);
  f.store.set("native-mcp:occurrence", {
    phase: "uncertain",
    assignmentWorkId: "occurrence",
  } as never);
  assert.equal(projectRoutineInspection(f.chat, run)?.status, "unconfirmed");
  f.store.set("native-mcp:occurrence", {
    phase: "accepted",
    assignmentWorkId: "occurrence",
    environmentId: "owned",
    projectId: "project",
    accepted: { threadId: "worker", runId: "worker-run" },
    contract: { projectId: "project", workspaceRoot: "/project" },
    native: { commandId: "command" },
  } as never);
  assert.equal(projectRoutineInspection(f.chat, run)?.status, "running");
  worker.status = "completed";
  f.store.set("workers:occurrence", [worker]);
  assert.equal(projectRoutineInspection(f.chat, run)?.status, "unconfirmed");
  const report = {
    event: {
      workId: "occurrence",
      environmentId: "owned",
      threadId: "worker",
      runId: "wrong-run",
      update: { kind: "completed" },
    },
    status: "completed",
    summary: "Actual project outcome",
    fact: { phase: "visible", messageId: "visible-result" },
  };
  f.store.set("worker-report:wrong", report as never);
  assert.equal(
    projectRoutineInspection(f.chat, run)?.status,
    "unconfirmed",
    "another run's visible result is not this occurrence's result",
  );
  f.store.set("worker-report:progress", {
    ...report,
    event: { ...report.event, runId: "worker-run", update: { kind: "worker-progress" } },
  } as never);
  assert.equal(
    projectRoutineInspection(f.chat, run)?.status,
    "unconfirmed",
    "visible progress is not the finished outcome",
  );
  f.store.set("worker-report:exact", {
    ...report,
    event: { ...report.event, runId: "worker-run" },
  } as never);
  assert.deepEqual(projectRoutineInspection(f.chat, run), {
    status: "succeeded",
    error: null,
    outcome: {
      text: "Actual project outcome",
      runId: "worker-run",
      messageId: "visible-result",
      delivered: true,
    },
  });
});
