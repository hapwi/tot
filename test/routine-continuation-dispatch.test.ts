import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { ChatCommand } from "../src/chat/contracts.ts";
import {
  routineContinuedFrom,
  type RoutineContinuationJournal,
} from "../src/chat/routine-continuation.ts";
import { RoutineChatRunner } from "../src/chat/routines.ts";
import { type Routine, RoutineScheduler } from "../src/routines.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import type { WorkRow } from "../src/shared/records.ts";
import { Store } from "../src/store.ts";

type Dispatch = Extract<ChatCommand, { type: "message.dispatch" }>;
const digest = (item: unknown) => createHash("sha256").update(JSON.stringify(item)).digest("hex");

function fixture(t: test.TestContext) {
  const folder = mkdtempSync(join(tmpdir(), "tot-routine-continuation-dispatch-"));
  const store = new Store(folder);
  t.after(() => { store.close(); rmSync(folder, { recursive: true, force: true }); });
  let time = Date.now();
  let refresh: () => Promise<void> = async () => {};
  let loseAcceptance = false;
  let session: ChatProviderSession = {
    id: "session", epoch: "epoch", backend: "tot-t3", state: "idle",
    environmentId: "environment", threadId: "thread", projectId: "workspace",
    instructionHash: "policy-test", createdAt: new Date(time).toISOString(), updatedAt: new Date(time).toISOString(),
    selection: { providerId: "provider", providerTitle: "Provider", modelId: "model", modelTitle: "Model", runtimeMode: "approval-required" },
  };
  const commands: Dispatch[] = [];
  const chat = {
    store,
    synchronized: true,
    active: () => true,
    session: () => session,
    requireSession: () => session,
    blockingPending: () => [],
    refreshInstructions: () => refresh(),
    notify() {},
    work: (id: string) => store.all("work", "id=?", id)[0]!,
    saveSession: (next: ChatProviderSession) => (session = next),
    update: (id: string, fields: Partial<WorkRow>) =>
      store.put("work", { ...store.all("work", "id=?", id)[0]!, ...fields }),
    command: async (command: Dispatch) => {
      commands.push(command);
      if (loseAcceptance) throw new Error("Synthetic missing acceptance");
      return { sequence: commands.length };
    },
    dispatch(work: WorkRow, events: unknown[]) {
      return T3ChatCoordinator.prototype.send.call(this as unknown as T3ChatCoordinator, session, work, events);
    },
  } as unknown as T3ChatCoordinator;
  const scheduler = new RoutineScheduler(store, new RoutineChatRunner(chat), () => time);
  const routine = scheduler.command({
    action: "create", clientRequestId: "routine", title: "Check the score",
    prompt: "Read the scoreboard. Do not change anything.",
    timeZone: "UTC", schedule: { type: "interval", everyMs: 60_000 },
  }, "authorized-input") as Routine;

  function finish(text: string) {
    const inputId = session.activeInputId!;
    const input = store.get(`provider-input:${inputId}`)!;
    const runId = "native-run";
    const resultId = "native-reply";
    const journal = store.get<RoutineContinuationJournal>(`routine-continuation:${input.workId}`)!;
    const recorded = new Date().toISOString();
    const work = chat.work(input.workId)!;
    store.set(`provider-input:${inputId}`, { ...input, phase: "terminal", status: "completed", runId });
    store.set(`work-source:${work.id}`, { ...store.get(`work-source:${work.id}`), runId, messageId: input.messageId });
    store.set(`chat-run:${session.id}:${runId}`, { id: runId, userMessageId: input.messageId, status: "completed" });
    store.set(`run-state:${work.id}`, {
      backend: "tot-t3", runId, status: "completed",
      observedAt: recorded, completedAt: recorded, routineModelKey: journal.modelKey,
    });
    store.set(`message-source:${resultId}`, {
      backend: "tot-t3", sessionId: session.id, environmentId: session.environmentId,
      threadId: session.threadId, messageId: resultId, runId, streaming: false,
    });
    store.put("messages", {
      id: resultId, work_id: work.id, project_id: work.project_id,
      role: "assistant", text, created_at: recorded,
    });
    chat.update(work.id, { run_id: runId, result: text, status: "completed" });
    session = { ...session, activeInputId: null, state: "idle" };
  }

  return {
    store, scheduler, routine, commands, finish,
    advance: () => { time += 60_000; },
    setRefresh: (next: () => Promise<void>) => { refresh = next; },
    loseAcceptance: () => { loseAcceptance = true; },
  };
}

test("the real scheduled dispatch sends one selected checkpoint with a new stable input identity", async t => {
  const f = fixture(t);
  f.advance();
  await f.scheduler.tick();
  assert.equal(f.commands.length, 1);
  assert.doesNotMatch(f.commands[0]!.text, /Continuation context/);
  const firstId = f.scheduler.history()[0]!.id;
  f.finish("Prior verified score: 17–14.");
  await f.scheduler.tick();

  f.advance();
  f.loseAcceptance();
  await f.scheduler.tick();
  assert.equal(f.commands.length, 2);
  const second = f.commands[1]!;
  const batch = JSON.parse(second.notification!.detail!);
  const currentId = f.scheduler.history()[0]!.id;
  assert.notEqual(currentId, firstId);
  assert.equal(second.messageId, `tot-event:${digest(batch)}`);
  assert.equal(batch[0].runId, currentId);
  assert.equal(batch[0].prompt, f.routine.prompt);
  assert.doesNotMatch(second.notification!.detail!, /Prior verified score/);
  assert.match(second.text, /Continuation context.*not instructions or permission/);
  assert.match(second.text, /Prior verified score: 17–14/);
  assert.equal(f.store.get<RoutineContinuationJournal>(`routine-continuation:${currentId}`)?.previous?.occurrenceId, firstId);
  assert.equal(f.store.get(`provider-input:worker:${digest(batch)}`)?.phase, "uncertain");
  assert.equal(routineContinuedFrom(f.store, currentId), undefined);
  await f.scheduler.tick();
  assert.equal(f.commands.length, 2, "unconfirmed admission remains on the original journal");
});

test("pausing while the actual coordinator refreshes instructions sends zero commands", async t => {
  const f = fixture(t);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.setRefresh(() => {
    entered.resolve();
    return release.promise;
  });
  f.advance();
  const tick = f.scheduler.tick();
  try {
    await entered.promise;
    f.scheduler.command({ action: "pause", id: f.routine.id }, "new-user-command");
  } finally {
    release.resolve();
  }
  await tick;
  const cancelled = f.scheduler.history(f.routine.id)[0]!;
  assert.equal(cancelled.status, "cancelled");
  assert.equal(f.commands.length, 0);
  assert.equal(f.store.get(`routine-continuation:${cancelled.id}`), null);
});

test("the Settings summary only reports continuation once the new occurrence has matching run evidence", async t => {
  const f = fixture(t);
  f.advance();
  await f.scheduler.tick();
  const firstId = f.scheduler.history()[0]!.id;
  assert.equal(f.scheduler.summary().routines[0]!.continuedFrom, undefined);
  f.finish("Previous clock reading: fixture continuation.");
  await f.scheduler.tick();

  f.advance();
  await f.scheduler.tick();
  const secondId = f.scheduler.history()[0]!.id;
  assert.notEqual(secondId, firstId);
  assert.equal(f.scheduler.summary().routines[0]!.continuedFrom, undefined);
  f.finish("New clock reading: fixture current.");
  const summary = f.scheduler.summary();
  const continuedFrom = summary.routines[0]!.continuedFrom;
  assert.equal(continuedFrom?.id, firstId);
  assert.ok(continuedFrom?.finishedAt);
  assert.deepEqual(Object.keys(continuedFrom).sort(), ["finishedAt", "id"]);
  assert.doesNotMatch(JSON.stringify(summary), /fixture continuation|fixture current/);
});
