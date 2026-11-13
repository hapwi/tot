import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { ActAs } from "../src/act-as.ts";
import { RoutineScheduler, type Routine } from "../src/routines.ts";
import { personaRoutine } from "../src/chat/persona-routines.ts";
import {
  nativeProjection,
  nativeThread,
  nativeRun,
  nativeMessage,
} from "./fixtures/native-projection.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-reminder-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const actAs = new ActAs(directory, store);
  for (const id of ["fantasy", "calendar"])
    actAs.save({ id, name: id, instructions: "Help the user." });
  actAs.bindThread("fantasy", "persona");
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
  const provider = { id: "provider", providerInstanceId: "codex", providerSessionId: "session" };
  const projection = nativeProjection({
    thread: nativeThread("persona", { projectId: "scratch", creationSource: "server" }),
    runs: [
      nativeRun("run", "persona", "running", {
        userMessageId: "input",
        providerThreadId: "provider",
      }),
    ],
    providerThreads: [provider] as never,
    messages: [
      nativeMessage("input", {
        role: "user",
        runId: "run",
        text: "Instructions plus current request",
      }),
    ],
  });
  store.set("persona-browser-input:persona:input", { sourceWorkId: "user-request" });
  store.set("persona-request-kind:persona:input", "user");
  const original = nativeMessage("user-request", {
    role: "user",
    text: "Remind me tonight at 8 pm about this",
  });
  let duringRead = () => {};
  const chat = {
    store,
    actAs,
    routines: scheduler,
    requireSession: () => ({ threadId: "main" }),
    rpc: {
      request: async () => {
        duringRead();
        return nativeProjection({ thread: nativeThread("main"), messages: [original] });
      },
    },
    nativeMcp: { childScope: async () => projection },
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
  const call = (input: Record<string, unknown> = args) =>
    personaRoutine(
      chat,
      { threadId: "persona", providerInstanceId: "codex", runtimeProviderSessionId: "session" },
      input,
      projection,
      () => {},
    );
  return {
    store,
    scheduler,
    projection,
    original,
    args,
    call,
    duringRead: (callback: () => void) => {
      duringRead = callback;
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
