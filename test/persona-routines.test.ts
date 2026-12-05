import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { ActAs } from "../src/act-as.ts";
import { bindActingFor } from "../src/acting-for.ts";
import { RoutineScheduler, type Routine } from "../src/routines.ts";
import { personaRoutine } from "../src/chat/persona-routines.ts";
import {
  nativeProjection,
  nativeThread,
  nativeRun,
  nativeMessage,
} from "./fixtures/native-projection.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";

function fixture(t: test.TestContext, projectBot = false) {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-reminder-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const actAs = new ActAs(directory, store);
  for (const id of ["fantasy", "calendar"])
    actAs.save({ id, name: id, instructions: "Help the user." });
  const threadId = projectBot ? "tot-project-bot:fixture" : "persona";
  const session = { id: "chat", epoch: 1, environmentId: "tot-env", threadId: "main" };
  if (projectBot) {
    store.set("connection", { owner: "tot", environmentId: session.environmentId } as never);
    store.set("chat-t3-runtime", { environmentId: session.environmentId } as never);
    store.set("discovery", { projects: [{ id: "scratch", title: "Scratch" }] } as never);
  }
  const ownerId = projectBot ? actAs.projectBots()[0]!.id : "fantasy";
  actAs.bindThread(ownerId, threadId);
  const scheduler = new RoutineScheduler(
    store,
    {
      ready: () => true,
      start: async () => {},
      inspect: () => ({ status: "pending", error: null }),
    },
    () => Date.parse("2026-11-11T18:00:00Z"),
  );
  scheduler.personaExists = (id) => actAs.list().some((persona) => persona.id === id);
  scheduler.liveProjectTarget = async (id) => ({
    projectId: id, title: "Scratch", environmentId: session.environmentId,
    workspaceRoot: "/fixture/scratch", runtimeMode: "full-access", interactionMode: "default",
  });
  const provider = { id: "provider", providerInstanceId: "codex", providerSessionId: "session" };
  const projection = nativeProjection({
    thread: nativeThread(threadId, { projectId: "scratch", creationSource: "server" }),
    runs: [
      nativeRun("run", threadId, "running", {
        userMessageId: "input",
        providerThreadId: "provider",
      }),
    ],
    providerThreads: [provider] as never,
    messages: [
      nativeMessage("input", {
        threadId,
        creationSource: "server",
        role: "user",
        runId: "run",
        text: "Instructions plus current request",
      }),
    ],
  });
  store.set(`persona-browser-input:${threadId}:input`, { sourceWorkId: "user-request" });
  store.set(`persona-request-kind:${threadId}:input`, "user");
  const original = nativeMessage("user-request", {
    role: "user",
    text: "Remind me tonight at 8 pm about this",
  });
  let duringRead = () => {};
  let duringScope = async () => {};
  const chat = {
    store,
    actAs,
    routines: scheduler,
    requireSession: () => session,
    rpc: {
      request: async () => {
        duringRead();
        return nativeProjection({ thread: nativeThread("main"), messages: [original] });
      },
    },
    nativeMcp: { childScope: async () => {
      await duringScope();
      return projection;
    } },
  } as unknown as T3ChatCoordinator;
  const args = {
    action: "create",
    clientRequestId: "reminder",
    title: "Retry the claim",
    prompt: "Remind the user to review their pending claim. Do not submit a claim.",
    timeZone: "America/Phoenix",
    schedule: { type: "once", runAt: "2026-11-11T20:00:00-07:00" },
    evidence: "Remind me tonight at 8 pm",
  };
  const call = (input: Record<string, unknown> = args, initial = projection) =>
    personaRoutine(
      chat,
      { threadId, providerInstanceId: "codex", runtimeProviderSessionId: "session" },
      input,
      initial,
      () => {},
    );
  return {
    store,
    scheduler,
    projection,
    original,
    args,
    call,
    direct: (text: string, recipient = ownerId) => {
      store.set("project-conversation:input", true);
      store.set("project-bot-input:user-request", JSON.stringify([
        session.id, session.epoch, session.environmentId, null, recipient, text,
      ]));
      bindActingFor(store, {
        route: "persona", originId: "user-request", environmentId: session.environmentId,
        threadId, messageId: "input", dispatch: "fixture",
      });
      duringRead = () => assert.fail("private conversation evidence must not read Main Tot");
    },
    duringRead: (callback: () => void) => {
      duringRead = callback;
    },
    duringScope: (callback: () => Promise<void>) => {
      duringScope = callback;
    },
  };
}

test("a direct persona request saves a one-time reminder with exact timezone, ownership and retry identity", async (t) => {
  const f = fixture(t);
  const result = await f.call();
  const routine = result.structuredContent as unknown as Routine;
  assert.equal(routine.actAs, "fantasy");
  assert.equal(routine.sourceWorkId, "user-request");
  assert.equal(routine.timeZone, "America/Phoenix");
  assert.equal(routine.nextRunAt, "2026-11-12T03:00:00.000Z");
  assert.deepEqual(await f.call(), result);
  assert.equal(f.scheduler.list().length, 1);
  await f.call({ action: "pause", id: routine.id, evidence: "Remind me tonight" });
  assert.equal(f.scheduler.list()[0].enabled, false);
});

test("a persona can read and manage only its own routines", async (t) => {
  const f = fixture(t);
  await f.call();
  const other = f.scheduler.command(
    { ...f.args, clientRequestId: "other", actAs: "calendar" },
    "other-request",
  ) as Routine;
  const listed = (await f.call({ action: "list" })).structuredContent as { routines: Routine[] };
  assert.deepEqual(
    listed.routines.map((routine) => routine.actAs),
    ["fantasy"],
  );
  await assert.rejects(
    f.call({ action: "delete", id: other.id, evidence: "Remind me" }),
    /owned by this persona/,
  );
  await assert.rejects(f.call({ ...f.args, actAs: "calendar" }), /derives the owner/);
  await assert.rejects(f.call({ ...f.args, projectId: "project" }), /derives the owner/);
});

test("a direct persona request can rebind its routine to the host browser without changing its authority", async (t) => {
  const f = fixture(t);
  const routine = (await f.call()).structuredContent as unknown as Routine;
  const statement = "Switch this routine to the Tot host's browser";
  const update = { action: "update", id: routine.id, useHostBrowser: true, evidence: statement };
  let hostBrowser: string | null = null;
  f.scheduler.hostBrowserClientId = () => hostBrowser;
  await assert.rejects(f.call(update), /exact current user's/);
  f.direct(statement);
  f.store.set("persona-request-kind:persona:input", "routine");
  await assert.rejects(f.call(update), /direct user scheduling request/);
  f.store.set("persona-request-kind:persona:input", "user");
  await assert.rejects(f.call(update), /Connect the Tot desktop browser on the host/);
  assert.deepEqual(f.scheduler.list(), [routine]);
  hostBrowser = "registered-rune-host";
  const rebound = (await f.call(update)).structuredContent as unknown as Routine;
  assert.deepEqual(rebound, { ...routine, browserClientId: "registered-rune-host" });
  assert.deepEqual(f.scheduler.history(routine.id), []);
});

test("private persona scheduling uses the original user receipt, not its injected instructions", async (t) => {
  const f = fixture(t);
  f.direct("Remind me tonight at 8 pm about this");
  await assert.rejects(f.call({ ...f.args, evidence: "Instructions plus current request" }), /exact current user's/);
  f.direct("Remind me tonight at 8 pm about this", "calendar");
  await assert.rejects(f.call(), /exact current user's/);
  f.direct("Remind me tonight at 8 pm about this");
  const routine = (await f.call()).structuredContent as unknown as Routine;
  assert.equal(routine.actAs, "fantasy");
  await f.call({ action: "update", id: routine.id, title: "Evening reminder", evidence: f.args.evidence });
  assert.equal(f.scheduler.list()[0]!.title, "Evening reminder");
});

test("a registered project bot checks and changes routines only for its project", async (t) => {
  const f = fixture(t, true);
  f.direct("Remind me tonight at 8 pm about this");
  const own = (await f.call()).structuredContent as unknown as Routine;
  assert.equal(own.projectId, "scratch");
  assert.equal(own.actAs, undefined);
  assert.equal(own.projectTarget?.runtimeMode, "approval-required");
  assert.deepEqual(await f.call(), { content: [{ type: "text", text: JSON.stringify(own) }], structuredContent: own });
  const persona = f.scheduler.command({
    ...f.args, clientRequestId: "persona", actAs: "fantasy",
  }, "different-user-request") as Routine;
  const otherProject = { ...f.args, clientRequestId: "another-project", projectId: "another-project" };
  const other = (await f.scheduler.prepareCommand(otherProject, "other-project-request"))() as Routine;
  const listed = (await f.call({ action: "list" })).structuredContent as { routines: Routine[] };
  assert.deepEqual(listed.routines.map(({ id }) => id), [own.id]);
  assert.deepEqual((await f.call({ action: "history", id: own.id })).structuredContent, { history: [] });
  await assert.rejects(f.call({ action: "history", id: persona.id }), /owned by this project/);
  await assert.rejects(f.call({ action: "delete", id: other.id, evidence: f.args.evidence }), /owned by this project/);
  const statement = "Switch this routine to the Tot host's browser";
  const rebind = { action: "update", useHostBrowser: true, evidence: statement };
  f.direct(statement);
  f.scheduler.hostBrowserClientId = () => "registered-host";
  await assert.rejects(f.call({ ...rebind, id: other.id }), /owned by this project/);
  const rebound = (await f.call({ ...rebind, id: own.id })).structuredContent;
  assert.deepEqual(rebound, { ...own, browserClientId: "registered-host" });
  f.direct(f.args.evidence);
  await f.call({ action: "pause", id: own.id, evidence: f.args.evidence });
  await f.call({ action: "resume", id: own.id, evidence: f.args.evidence });
  await f.call({ action: "delete", id: own.id, evidence: f.args.evidence });
  assert.equal((await f.call({ action: "list" })).structuredContent?.total, 0);
  f.projection.thread.projectId = "another-project";
  await assert.rejects(f.call({ action: "list" }), /no longer active/);
});

test("overlapping project routine saves retain each request's verified permission modes", async (t) => {
  const f = fixture(t, true);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.duringScope(async () => {
    entered.resolve();
    await release.promise;
  });
  f.projection.thread.runtimeMode = "approval-required";
  f.projection.thread.interactionMode = "plan";
  const strict = f.call();
  await entered.promise;
  f.duringScope(async () => {});
  const relaxed = nativeProjection({
    ...f.projection,
    thread: { ...f.projection.thread, runtimeMode: "full-access", interactionMode: "default" },
  });
  const second = await f.call({ ...f.args, clientRequestId: "second" }, relaxed);
  release.resolve();
  const first = (await strict).structuredContent as unknown as Routine;
  assert.deepEqual(
    [first, second.structuredContent as unknown as Routine].map(({ projectTarget }) => ({
      runtime: projectTarget?.runtimeMode,
      interaction: projectTarget?.interactionMode,
    })),
    [{ runtime: "approval-required", interaction: "plan" },
      { runtime: "full-access", interaction: "default" }],
  );
});

test("routine writes require the current user's instruction, not scheduled runs, quoted skill text or completion turns", async (t) => {
  for (const mode of ["evidence", "routine", "completion", "unregistered", "stop", "steer"])
    await t.test(mode, async (t) => {
      const f = fixture(t);
      if (mode === "evidence") f.args.evidence = "Instructions plus current request";
      if (mode === "routine") f.store.set("persona-request-kind:persona:input", "routine");
      if (mode === "completion")
        f.original.delegatedCompletion = {
          parentRunId: "old",
          generation: 1,
          taskIds: ["helper"],
        } as never;
      if (mode === "unregistered") f.projection.thread.id = "helper";
      if (mode === "stop") f.duringRead(() => f.store.set("stopped-run:run", true));
      if (mode === "steer")
        f.duringRead(() =>
          f.projection.messages.push(nativeMessage("new-input", { role: "user", runId: "run" })),
        );
      await assert.rejects(f.call(), /instruction|direct user|active|changed/);
      assert.equal(f.scheduler.list().length, 0);
    });
});
