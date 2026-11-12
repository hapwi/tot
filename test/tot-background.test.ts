import test from "node:test";
import { nativeMessage, nativeRun, nativeProjection, nativeThread } from "./fixtures/native-projection.ts";
import type { WorkRow } from "../src/shared/records.ts";
import assert from "node:assert/strict";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { BackgroundWork } from "../src/chat/background.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { prepareDeveloperBrief } from "../src/chat/developer-brief.ts";

test("addressing answered overlapping requests stays private but a new blocker is visible", async t => {
  const f = await fixture(t);
  f.store.put("work", { ...f.original, status: "awaiting_request_review" });
  f.store.set("chat-retained-request:task", { workId: "task", status: "pending" } as never);
  f.background.coordinator.bindControl(f.control);
  f.store.put("work", { ...f.original, status: "completed" });
  f.store.set("chat-retained-request:task", { workId: "task", status: "addressed", reason: "Both tasks were already closed in chat." } as never);
  const facts: string[] = [];
  t.mock.method(f.main, "recordFact", async (fact: any) => { facts.push(fact.text); return { messageId: fact.messageId }; });
  f.background.coordinator.onBackgroundResult!("control", "Verified both tasks were already closed.", "closed-again");
  await f.background.flush();
  assert.deepEqual(facts, []);
  assert.equal(f.store.get("chat-background-result:control")?.delivered, true);
  f.store.set("chat-background-result:control", null);
  f.store.set("chat-retained-request:task", { workId: "task", status: "blocked", reason: "Provider needs sign-in." } as never);
  f.background.coordinator.onBackgroundResult!("control", "Provider needs sign-in.", "new-blocker");
  await f.background.flush();
  assert.equal(facts.length, 1);
});

test("an accepted worker notification can prepare only its bounded continuation feedback", async (t) => {
  const f = await fixture(t);
  f.background.coordinator.bindControl(f.control);
  f.background.coordinator.update("control", { run_id: "background-run" });
  f.store.set("workers:task", [{ environmentId: "tot", projectId: "project", threadId: "project-thread", runId: "project-run" }]);
  f.store.set("work-worker-environment:task", "tot");
  f.store.set("discovery", { projects: [{ id: "project", title: "Tot", workspaceRoot: "/project" }] } as never);
  const input = { intendedBehavior: "Continue the authorized work", context: "Use the accepted worker", acceptanceCriteria: ["Preserve original scope"], projectId: "project" };
  const source = f.background.coordinator.work("control")!;
  assert.equal(prepareDeveloperBrief(f.store, source, input).assignmentWorkId, "control");
  assert.throws(() => prepareDeveloperBrief(f.store, source, { ...input, feedbackIds: ["task"] }), /feedback/);
  f.store.set("stop:task", true);
  assert.throws(() => prepareDeveloperBrief(f.store, source, input), /continuation/);
});

test("background stream failure and recovery leave the main chat connection status alone", async (t) => {
  const { background, main, store } = await fixture(t);
  store.set("chat-connection-error", null);
  t.mock.method(background.coordinator.rpc, "request", async () => {
    throw new Error("Background stream failed");
  });
  t.mock.method(background.coordinator, "pumpBudget", async () => {});
  T3ChatCoordinator.prototype.recover.call(background.coordinator);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(store.get("chat-connection-error"), null);
  assert.match(store.get("chat-background-error") ?? "", /disconnected/);
  background.coordinator.receive({ kind: "synchronized" });
  assert.equal(store.get("chat-background-error"), null);
  assert.equal(store.get("chat-connection-error"), null);
  assert.equal(main.session()?.id, "main");
});

async function fixture(t: test.TestContext) {
  const f = coordinatorFixture(t, T3ChatCoordinator);
  const main = f.coordinator;
  f.store.set("coordinator-backend", "tot-t3");
  f.store.set("connection", {
    owner: "tot",
    environmentId: "tot",
    endpoint: "http://127.0.0.1:4319",
    token: "secret",
    expiresAt: Date.now() + 3600000,
    credentialId: "tot",
  });
  const session: ChatProviderSession = {
    id: "main",
    backend: "tot-t3",
    epoch: "main-epoch",
    projectId: "scratch",
    threadId: "main-thread",
    environmentId: "tot",
    state: "idle",
    activeInputId: null,
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "model",
      modelTitle: "Model",
      runtimeMode: "approval-required",
    },
    createdAt: "2026-10-25",
    updatedAt: "2026-10-25",
  };
  main.saveSession(session);
  f.store.set("chat-current-session", session.id);
  const background = new BackgroundWork(main, f.directory, "http://127.0.0.1:4317", () => {});
  t.after(() => background.coordinator.close());
  t.mock.method(main, "command", async (command: any) => {
    assert.equal(command.type, "thread.create");
    assert.equal(command.projectId, "scratch");
    assert.notEqual(command.threadId, session.threadId);
    return { sequence: 1 };
  });
  t.mock.method(background.coordinator, "recover", () => {});
  await background.initialize();
  const original: WorkRow = {
    id: "task",
    project_id: "project",
    coordinator_id: "tot-t3:main",
    request: "Do authorized work",
    prompt: "",
    status: "waiting_for_workers",
    thread_id: null,
    run_id: null,
    message_id: null,
    credential_id: null,
    result: null,
    error: null,
    activity: "[]",
    created_at: "2026-10-25",
    updated_at: "2026-10-25",
  };
  f.store.put("work", original);
  f.store.set("work-source:task", {
    backend: "tot-t3",
    sessionId: session.id,
    epoch: session.epoch,
    threadId: session.threadId,
    environmentId: "tot",
  });
  const control = {
    ...original,
    id: "control",
    request: "",
    status: "queued",
    thread_id: session.threadId,
  };
  f.store.put("work", control);
  f.store.set("work-kind:control", "provider-control");
  f.store.set("work-source:control", {
    ...f.store.get("work-source:task"),
    assignmentWorkId: original.id,
  });
  f.store.set("worker-control:control", {
    workId: original.id,
    environmentId: "tot",
    threadId: "project-thread",
    runId: "project-run",
    eventKey: "event",
  });
  return { ...f, main, background, session, original, control };
}

test("slow background task updates leave the foreground dispatch independent", async (t) => {
  const f = await fixture(t);
  let finish!: () => void;
  const blocked = new Promise<void>((resolve) => {
    finish = resolve;
  });
  t.mock.method(f.background.coordinator, "send", () => blocked);
  const foreground: string[] = [];
  t.mock.method(f.main, "send", async (_session: any, work: any) => {
    foreground.push(work.id);
  });
  const background = f.main.dispatch(f.control, [{ key: "event" }]);
  f.store.put("work", { ...f.original, id: "new-user-message", request: "Hi", status: "queued" });
  f.store.set("work-source:new-user-message", { ...f.store.get("work-source:task") });
  await f.main.dispatch(f.main.work("new-user-message")!, null);
  assert.deepEqual(foreground, ["new-user-message"]);
  assert.equal(f.main.session()?.threadId, "main-thread");
  assert.equal(f.main.session()?.state, "idle");
  assert.equal(f.store.get("work-source:task")?.sessionId, "main");
  assert.equal(f.store.get("work-source:control")?.lane, "background");
  assert.equal(f.background.coordinator.backgroundScope("control")?.workIds[0], "task");
  finish();
  await background;
});

test("background delegation refuses user inputs, stopped tasks and changed ownership", async (t) => {
  const f = await fixture(t);
  assert.throws(
    () => f.background.coordinator.bindControl(f.original),
    /validated background control/,
  );
  f.store.set("stop:task", true);
  assert.throws(() => f.background.coordinator.bindControl(f.control), /unstopped task scope/);
  f.store.set("stop:task", null);
  f.store.set("chat-automation:main", { paused: true, at: new Date().toISOString() });
  assert.throws(() => f.background.coordinator.bindControl(f.control), /changed or stopped/);
  f.store.set("chat-automation:main", null);
  f.background.coordinator.bindControl(f.control);
  f.store.set("chat-background-parent", { sessionId: "other", epoch: "other" });
  assert.throws(() => f.background.coordinator.backgroundScope("control"), /changed or stopped/);
});

test("background results are delivered once without starting a foreground turn", async (t) => {
  const f = await fixture(t);
  const facts: string[] = [];
  t.mock.method(f.main, "recordFact", async (fact: any) => {
    facts.push(fact.text);
    return { messageId: fact.messageId };
  });
  f.background.coordinator.bindControl(f.control);
  f.store.put("work", { ...f.original, status: "completed" });
  f.background.coordinator.onBackgroundResult!(
    "control",
    "The task status is now current.",
    "background-result:run",
  );
  await f.background.flush();
  await f.background.flush();
  assert.match(facts[0]!, /^\*\*Update\*\* · project: Do authorized work\n\nThe task status is now current\./);
  assert.equal(facts.length, 1);
  assert.equal(f.main.session()?.activeRunId, undefined);
});

test("background results label every task using its own project environment", async (t) => {
  const f = await fixture(t);
  f.background.coordinator.bindControl(f.control);
  f.store.put("work", { ...f.original, id: "other", project_id: "tot-project", request: "Fix Tot chat" });
  const scope = f.store.get("chat-background-control:control")!;
  f.store.set("chat-background-control:control", { ...scope, workIds: ["task", "other"] });
  f.store.put("work", { ...f.original, status: "completed" });
  f.store.set("workers:task", [{ environmentId: "legacy", projectId: "project", threadId: "old", runId: "old-run" }]);
  f.store.set("discovery", { projects: [{ id: "project", title: "Wrong current project" }, { id: "tot-project", title: "Tot" }] } as never);
  const slot = "env-abcdefghij";
  f.store.set("environment-registry", { version: 1, remotes: [
    { slot, label: "Legacy", endpoint: "https://legacy.example", enabled: false, addedAt: 1 },
  ] });
  f.store.set(`connection:${slot}`, { environmentId: "legacy" } as never);
  f.store.set(`discovery:${slot}`, { projects: [{ id: "project", title: "Nicolette" }] } as never);
  const facts: string[] = [];
  t.mock.method(f.main, "recordFact", async (fact: any) => { facts.push(fact.text); return { messageId: fact.messageId }; });
  f.background.coordinator.onBackgroundResult!("control", "Both changes are ready.", "background-result:run");
  await f.background.flush();
  assert.deepEqual(facts, ["**Update** · Nicolette: Do authorized work; Tot: Fix Tot chat\n\nBoth changes are ready."]);
});

test("housekeeping without a durable outcome stays private regardless of its wording", async t => {
  const f = await fixture(t);
  f.background.coordinator.bindControl(f.control);
  t.mock.method(f.main, "recordFact", async () => assert.fail("Housekeeping entered chat"));
  f.store.put("work", { ...f.original, updated_at: "2026-10-26", activity: "Checked ownership again" });
  f.background.coordinator.onBackgroundResult!("control", "I refreshed memory and checked the saved blockers again.", "background-result:no-change");
  await f.background.flush();
  assert.equal(f.store.get("chat-background-result:control")?.delivered, true);
});

test("a newly assessed completion is delivered once even when the task's status was already completed", async t => {
  const f = await fixture(t);
  f.store.put("work", { ...f.original, status: "completed" });
  f.background.coordinator.bindControl(f.control);
  const facts: string[] = [];
  t.mock.method(f.main, "recordFact", async (fact: any) => { facts.push(fact.text); return { messageId: fact.messageId }; });
  for (const run of ["first", "follow-up"]) {
    const reportKey = `worker-report:${run}` as const;
    f.store.set("worker-control:control", { ...f.store.get("worker-control:control")!, reportKey });
    f.store.set(reportKey, { phase: "delivered", status: "completed",
      event: { workId: "task", runId: run, update: { kind: "completed" } } } as never);
    f.background.coordinator.onBackgroundResult!("control", `Finished ${run} changes; focused checks passed.`, `result:${run}`);
    await f.background.flush();
    const result = f.store.get("chat-background-result:control")!;
    f.store.set("chat-background-result:control", { ...result, delivered: false });
    await f.background.flush();
    // Start the next independent result with its own message identity.
    f.store.set("chat-background-result:control", null);
  }
  assert.equal(facts.length, 2);
  assert.deepEqual(facts, [
    "Finished first changes; focused checks passed.",
    "Finished follow-up changes; focused checks passed.",
  ]);
});

test("Tot answers after a finished card even when the task gate and assessment stay unchanged", async t => {
  const f = await fixture(t);
  f.store.put("work", { ...f.original, status: "blocked", error: "Retained verification gate" });
  f.background.coordinator.bindControl(f.control);
  const reportKey = "worker-report:pushed-follow-up";
  const event = { workId: "task", environmentId: "tot", threadId: "project-thread",
    runId: "project-run", update: { kind: "completed" } };
  f.store.set("worker-control:control", { ...f.store.get("worker-control:control")!, reportKey });
  f.store.set(reportKey, { phase: "pending", event } as never);
  const summary = "Done — I pushed the saved-card and session-price fixes to the existing PR. The dev preview is still running. Payment verification remains open.";
  const facts: string[] = [];
  let available = false;
  t.mock.method(f.main, "recordFact", async (fact: any) => {
    if (!available) return null;
    facts.push(fact.text);
    return { messageId: fact.messageId };
  });
  f.background.coordinator.onBackgroundResult!("control", summary, "push-result");
  await f.background.flush();
  assert.notEqual(f.store.get("chat-background-result:control")?.delivered, true,
    "the answer waits for the finished card instead of being dropped as no-change");
  f.store.set(reportKey, { ...f.store.get(reportKey)!,
    fact: { phase: "visible", messageId: "finished-card" } } as never);
  await f.background.flush();
  assert.notEqual(f.store.get("chat-background-result:control")?.delivered, true,
    "a failed visible delivery stays pending");
  available = true;
  await f.background.flush();
  await f.background.flush();
  assert.deepEqual(facts, [summary], "the conversational reply is separate from the card");
  // Tot's chat answer settles the report so it is not re-sent, but never records an outcome.
  assert.equal(f.store.get(reportKey)?.acknowledgement?.kind, "answered-result");
  assert.equal(f.store.get("provider-outcome:task") ?? null, null, "delivery does not invent an assessment");
  assert.equal(f.store.all("work", "id=?", "task")[0]?.status, "blocked");
  assert.equal(f.main.session()?.activeRunId, undefined, "no foreground model turn is needed");

  // Late assessment and recovery must not announce the same finished run again.
  f.store.set(reportKey, { ...f.store.get(reportKey)!, phase: "delivered", status: "completed", summary });
  f.store.put("work", { ...f.original, status: "completed", error: null });
  const result = f.store.get("chat-background-result:control")!;
  f.store.set("chat-background-result:control", { ...result, delivered: false });
  const recovered = new BackgroundWork(f.main, f.directory, "http://127.0.0.1:4317", () => {});
  t.after(() => recovered.coordinator.close());
  await recovered.flush();
  assert.deepEqual(facts, [summary]);

  const blocker = "The changes are pushed, but payment verification needs your input.";
  f.store.set(reportKey, { ...f.store.get(reportKey)!, status: "blocked", summary: blocker });
  f.store.set("chat-background-result:control", { ...result, delivered: false });
  await recovered.flush();
  await recovered.flush();
  assert.deepEqual(facts, [summary, blocker], "a new actionable blocker is still reported");
});

test("Tot's answer to a handoff covered by the finished card reaches chat and settles that run", async t => {
  const f = await fixture(t);
  f.store.put("work", { ...f.original, status: "waiting_for_workers" });
  f.background.coordinator.bindControl(f.control);
  const run = { workId: "task", environmentId: "tot", threadId: "project-thread", runId: "project-run" };
  // The run's handoff was answered by Tot, then dismissed because the run's own card was visible.
  f.store.set("worker-control:control", { ...f.store.get("worker-control:control")!, reportKey: "worker-report:handoff" });
  f.store.set("worker-report:handoff", { phase: "dismissed", event: { ...run, update: { kind: "worker-handoff" } },
    acknowledgement: { kind: "visible-terminal-result", acknowledgedAt: "2026-11-11" } } as never);
  f.store.set("worker-report:result", { phase: "pending", event: { ...run, update: { kind: "completed" } },
    fact: { phase: "pending", messageId: "card" } } as never);
  const facts: string[] = [];
  t.mock.method(f.main, "recordFact", async (fact: any) => { facts.push(fact.text); return { messageId: fact.messageId }; });
  const answer = "The syncing issue is still unresolved. Which device and app version are you on?";
  f.background.coordinator.onBackgroundResult!("control", answer, "handoff-answer");
  await f.background.flush();
  assert.deepEqual(facts, [], "the answer waits for the run's card");
  assert.notEqual(f.store.get("chat-background-result:control")?.delivered, true);
  f.store.set("worker-report:result", { ...f.store.get("worker-report:result")!, fact: { phase: "visible", messageId: "card" } } as never);
  await f.background.flush();
  await f.background.flush();
  assert.deepEqual(facts, [answer], "Tot's reply follows the card once, without an Update header");
  // The finished run is answered, so its wake no longer asks Tot again and again.
  assert.equal(f.store.get("worker-report:result")?.acknowledgement?.kind, "answered-result");
  assert.equal(f.store.all("work", "id=?", "task")[0]?.status, "waiting_for_workers", "no outcome is invented");
});

test("an unchanged task cannot borrow another run's finished card for a completion reply", async t => {
  const f = await fixture(t);
  f.background.coordinator.bindControl(f.control);
  const reportKey = "worker-report:other-run";
  f.store.set("worker-control:control", { ...f.store.get("worker-control:control")!, reportKey });
  f.store.set(reportKey, { phase: "pending", event: { workId: "task", environmentId: "tot",
    threadId: "project-thread", runId: "unrelated-run", update: { kind: "completed" } },
    fact: { phase: "visible", messageId: "other-card" } } as never);
  t.mock.method(f.main, "recordFact", async () => assert.fail("Unrelated result entered chat"));
  f.background.coordinator.onBackgroundResult!("control", "Done with another run.", "other-result");
  await f.background.flush();
});

test("completion delivery uses Tot's saved explanation instead of report packaging", async t => {
  const f = await fixture(t);
  f.store.put("work", { ...f.original, status: "completed" });
  f.background.coordinator.bindControl(f.control);
  const reportKey = "worker-report:plain-result";
  const summary = "The booking dialog opens smoothly now. First and repeat openings passed the browser check.";
  f.store.set("worker-control:control", { ...f.store.get("worker-control:control")!, reportKey });
  f.store.set(reportKey, { phase: "delivered", status: "completed", summary,
    event: { workId: "task", runId: "finished", update: { kind: "completed" } } } as never);
  const facts: string[] = [];
  t.mock.method(f.main, "recordFact", async (fact: any) => { facts.push(fact.text); return { messageId: fact.messageId }; });
  f.background.coordinator.onBackgroundResult!("control", "**Done**\n> Request: Fix the dialog\n\nInternal handoff packaging", "plain-result");
  await f.background.flush();
  await f.background.flush();
  assert.deepEqual(facts, [summary]);
});

test("new blockers are visible once and duplicate recovery stays quiet across coordinator recreation", async t => {
  const f = await fixture(t);
  const facts: string[] = [];
  t.mock.method(f.main, "recordFact", async (fact: any) => { facts.push(fact.text); return { messageId: fact.messageId }; });
  f.background.coordinator.bindControl(f.control);
  f.store.put("work", { ...f.original, status: "blocked", error: "Needs deployment approval" });
  f.background.coordinator.onBackgroundResult!("control", "The change is ready. Deployment needs your approval.", "background-result:approval");
  await f.background.flush();
  assert.equal(facts.length, 1);
  const result = f.store.get("chat-background-result:control")!;
  f.store.set("chat-background-result:control", { ...result, delivered: false });
  const recovered = new BackgroundWork(f.main, f.directory, "http://127.0.0.1:4317", () => {});
  t.after(() => recovered.coordinator.close());
  await recovered.flush();
  assert.equal(facts.length, 1);
  assert.equal(f.store.get("chat-background-result:control")?.delivered, true);
});

test("dismissed no-change housekeeping stays out of the main conversation", async (t) => {
  const f = await fixture(t);
  f.background.coordinator.bindControl(f.control);
  f.store.set("worker-control:control", { ...f.store.get("worker-control:control")!, reportKey: "worker-report:unchanged" });
  f.store.set("worker-report:unchanged", { phase: "dismissed" } as never);
  t.mock.method(f.main, "recordFact", async () => { assert.fail("Housekeeping was published"); });
  f.background.coordinator.onBackgroundResult!("control", "No change to task bookkeeping.", "background-result:run");
  await f.background.flush();
  assert.equal(f.store.get("chat-background-result:control")?.delivered, true);
});

test("creating a background coordinator does not reset an active foreground session", async (t) => {
  const f = await fixture(t);
  f.main.saveSession({
    ...f.session,
    state: "running",
    activeInputId: "user-input",
    activeRunId: "user-run",
  });
  const second = new BackgroundWork(f.main, f.directory, "http://127.0.0.1:4317", () => {});
  t.after(() => second.coordinator.close());
  assert.equal(f.main.session()?.state, "running");
  assert.equal(f.main.session()?.activeRunId, "user-run");
});

for (const kind of ["completed", "failed"] as const)
  test(`an unchanged ${kind} result is answered once while independent chat stays active`, async t => {
    const f = await fixture(t);
    f.background.coordinator.bindControl(f.control);
    f.main.saveSession({ ...f.session, state: "running", activeRunId: "settings-run", activeInputId: "settings" });
    const reportKey = `worker-report:unchanged-${kind}` as const;
    f.store.set("worker-control:control", { ...f.store.get("worker-control:control")!, reportKey });
    f.store.set(reportKey, { phase: "pending", event: { workId: "task", environmentId: "tot",
      threadId: "project-thread", runId: "project-run", update: { kind } },
      fact: { phase: "visible", messageId: "worker-card" } } as never);
    const facts: string[] = [];
    t.mock.method(f.main, "recordFact", async (fact: any) => { facts.push(fact.text); return { messageId: fact.messageId }; });
    const answer = kind === "failed" ? "The release failed; nothing was published. The existing owner retains the next step." : "Release is held; nothing was published. The approval gate still applies.";
    f.background.coordinator.onBackgroundResult!("control", answer, "assessment");
    await f.background.flush();
    await f.background.flush();
    assert.deepEqual(facts, [answer]);
    assert.equal(f.store.get(reportKey)?.acknowledgement?.kind, "answered-result");
    assert.equal(f.main.session()?.activeRunId, "settings-run");
    assert.equal(f.store.get("provider-outcome:task"), null);
  });

test("a stop arriving during reply delivery retains the undelivered assessment", async t => {
  const f = await fixture(t);
  f.background.coordinator.bindControl(f.control);
  f.store.put("work", { ...f.original, status: "blocked", error: "Needs approval" });
  t.mock.method(f.main, "recordFact", async (fact: any) => {
    f.store.set("stop:task", true);
    return { messageId: fact.messageId };
  });
  f.background.coordinator.onBackgroundResult!("control", "Needs approval; publication remains held.", "assessment");
  await f.background.flush();
  assert.notEqual(f.store.get("chat-background-result:control")?.delivered, true);
});

test("nested private completion retains scope and waits for its contextual final answer", async t => {
  const f = await fixture(t);
  const chat = f.background.coordinator;
  chat.bindControl(f.control);
  const session = chat.requireSession();
  const run = nativeRun("private-parent", session.threadId, "completed", {
    userMessageId: "parent-message",
    delegatedCompletion: { disposition: "open", nextGeneration: 2, delivery: {
      messageId: "child-completion", generation: 1, taskIds: ["child-task"],
      runId: "private-final", state: "queued" } },
  });
  f.store.set(`chat-message-work:${session.id}:parent-message`, "control");
  f.store.set(`chat-message-input:${session.id}:parent-message`, "parent-input");
  f.store.set("provider-input:parent-input", { id: "parent-input", workId: "control",
    sessionId: session.id, messageId: "parent-message", kind: "tool-result", phase: "accepted",
    runId: run.id, createdAt: "2026-11-02" });
  t.mock.method(chat, "recover", () => {});
  chat.update("control", { result: "Still inspecting the nested verification." });
  chat.receiveRun(run);
  assert.equal(f.store.get("chat-background-result:control"), null, "a yielded turn is not a final assessment");
  const notification = nativeMessage("child-completion", {
    threadId: session.threadId, role: "user", createdBy: "agent", creationSource: "server",
    runId: "private-final", text: "Nested verification finished",
    delegatedCompletion: { parentRunId: run.id, generation: 1, taskIds: ["child-task"] },
  });
  for (const key of ["stop:task", "stopped-run:private-parent"] as const) {
    f.store.set(key, true);
    chat.adoptNativeCompletion(notification);
    assert.equal(chat.work(notification.id), undefined, "stopped work is not adopted");
    f.store.set(key, null);
  }
  chat.adoptNativeCompletion(notification);
  chat.adoptNativeCompletion(notification);
  const completion = chat.work("child-completion")!;
  assert.ok(chat.owns(completion));
  assert.deepEqual(chat.backgroundScope(completion.id)?.workIds, ["task"]);
  assert.equal(f.store.all("work", "id=?", completion.id).length, 1);
  assert.equal(f.store.get("worker-control:child-completion")?.workId, "task");
  chat.receiveRun(nativeRun("private-final", session.threadId, "running", { userMessageId: completion.id }));
  f.store.set("workers:task", [{ environmentId: "tot", threadId: "project-thread", runId: "project-run", status: "completed" }]);
  chat.synchronized = true;
  assert.doesNotThrow(() => chat.source({ workId: "task", sourceWorkId: completion.id, coordinatorRunId: "private-final" }));
  chat.receiveMessage(nativeMessage("final-answer", { threadId: session.threadId, role: "assistant",
    runId: "private-final", text: "Verification finished. Publication remains held." }));
  chat.receiveRun(nativeRun("private-final", session.threadId, "completed", { userMessageId: completion.id }));
  const facts: string[] = [];
  f.store.put("work", { ...f.original, status: "blocked", error: "Approval needed" });
  t.mock.method(f.main, "recordFact", async (fact: any) => { facts.push(fact.text); return { messageId: fact.messageId }; });
  await f.background.flush();
  await f.background.flush();
  assert.equal(facts.length, 1);
  assert.match(facts[0]!, /Verification finished. Publication remains held./);
});

for (const status of ["completed", "failed"] as const) {
  test(`an accepted background receipt recovers its already ${status} run without another write`, async (t) => {
    const f = await fixture(t);
    const chat = f.background.coordinator;
    const control = chat.bindControl(f.control);
    const session = chat.requireSession();
    const input = {
      backend: "tot-t3" as const,
      id: "accepted-event",
      workId: control.id,
      sessionId: session.id,
      messageId: "event-message",
      commandId: "existing-command",
      phase: "accepted" as const,
      kind: "tool-result" as const,
      createdAt: "2026-10-25",
    };
    f.store.set(`provider-input:${input.id}`, input);
    f.store.set(`chat-message-work:${session.id}:${input.messageId}`, control.id);
    f.store.set(`chat-message-input:${session.id}:${input.messageId}`, input.id);
    chat.saveSession({ ...session, state: "sending", activeInputId: input.id, activeRunId: null });
    chat.synchronized = true;
    const run = nativeRun("already-finished", session.threadId, status, {
      userMessageId: input.messageId,
    });
    const answer = nativeMessage("answer", {
      runId: run.id,
      text: "The change is partial. The requested release remains blocked.",
    });
    let reads = 0;
    t.mock.method(chat.rpc, "request", async (method: string) => {
      assert.equal(method, "orchestration.getThreadProjection");
      reads++;
      return nativeProjection({
        thread: nativeThread(session.threadId),
        runs: [run],
        messages: [answer],
      });
    });
    t.mock.method(chat, "command", async () => {
      assert.fail("Recovery must not replay a write");
    });
    await f.background.initialize();
    assert.equal(chat.requireSession().state, "idle");
    assert.equal(f.store.get(`provider-input:${input.id}`)?.phase, "terminal");
    assert.equal(f.store.get(`provider-input:${input.id}`)?.status, status);
    assert.notEqual(chat.work("task").status, "completed");
    await f.background.initialize();
    assert.equal(reads, 1);
  });
}

for (const guard of ["missing", "nested", "stop", "interruption", "stream"] as const) {
  test(`accepted receipt recovery preserves ${guard} ownership`, async (t) => {
    const f = await fixture(t);
    const chat = f.background.coordinator;
    const control = chat.bindControl(f.control);
    const session = chat.requireSession();
    const input = {
      backend: "tot-t3" as const,
      id: "accepted-event",
      workId: control.id,
      sessionId: session.id,
      messageId: "event-message",
      commandId: "existing-command",
      phase: "accepted" as const,
      kind: "tool-result" as const,
      createdAt: "2026-10-25",
    };
    f.store.set(`provider-input:${input.id}`, input);
    f.store.set(`chat-message-work:${session.id}:${input.messageId}`, control.id);
    f.store.set(`chat-message-input:${session.id}:${input.messageId}`, input.id);
    chat.saveSession({ ...session, state: "sending", activeInputId: input.id, activeRunId: null });
    chat.synchronized = true;
    const run = nativeRun("existing", session.threadId, "waiting", {
      userMessageId: input.messageId,
      ...(guard === "nested" ? { delegatedCompletion: { disposition: "open" } as never } : {}),
    });
    const read = t.mock.method(chat.rpc, "request", async () => {
      if (guard === "stream") f.store.set(`provider-input:${input.id}`, { ...input, runId: "new-run" });
      if (guard === "stop") f.store.set("stop:task", { requestedAt: "2026-10-25" } as never);
      if (guard === "interruption")
        chat.saveSession({ ...chat.requireSession(), activeInputId: "new-user-input" });
      return nativeProjection({
        thread: nativeThread(session.threadId),
        runs: guard === "missing" ? [] : [run],
      });
    });
    await f.background.initialize();
    assert.equal(read.mock.calls.length, 1);
    assert.notEqual(chat.requireSession().state, "idle");
    assert.equal(f.store.get("chat-background-result:control"), null);
    assert.notEqual(chat.work("task").status, "completed");
    if (guard !== "nested")
      assert.equal(f.store.get(`provider-input:${input.id}`)?.phase, "accepted");
  });
}

test("a verified shipment is relayed once even when task status stays unchanged", async t => {
  const f = await fixture(t);
  f.background.coordinator.bindControl(f.control);
  const facts: string[] = [];
  t.mock.method(f.main, "recordFact", async (fact: any) => { facts.push(fact.text); return { messageId: fact.messageId }; });
  f.store.set("release-events", [{ id: "release", workId: "task", status: "shipped", version: "1.0.0", commit: "verified-commit" }] as never);
  f.background.coordinator.onBackgroundResult!("control", "Shipped 1.0.0. The connection task remains active.", "shipment-result");
  await f.background.flush();
  await f.background.flush();
  assert.equal(facts.length, 1);
  assert.match(facts[0], /Shipped 1.0.0.*connection task remains active/);
  assert.equal(f.main.work("task")?.status, "waiting_for_workers");
});

test("plain report delivery preserves verified shipment and unfinished follow-ups", async t => {
  const f = await fixture(t);
  f.background.coordinator.bindControl(f.control);
  f.store.put("work", { ...f.original, status: "completed" });
  const reportKey = "worker-report:shipment-summary";
  f.store.set("worker-control:control", { ...f.store.get("worker-control:control")!, reportKey });
  f.store.set(reportKey, { phase: "delivered", status: "completed", summary: "The routing fix is delivered.",
    context: { next: ["Verify the connection"], parts: [], ordered: [{ title: "Connection task", gate: "continue" }], shipment: { version: "1.0.0" } },
    event: { workId: "task", update: { kind: "completed" } } } as never);
  const facts: string[] = [];
  t.mock.method(f.main, "recordFact", async (fact: any) => { facts.push(fact.text); return { messageId: fact.messageId }; });
  f.background.coordinator.onBackgroundResult!("control", "Internal packaged report", "shipment-summary");
  await f.background.flush();
  await f.background.flush();
  assert.equal(facts.length, 1);
  assert.match(facts[0], /The routing fix is delivered/);
  assert.match(facts[0], /Still open: Verify the connection/);
  assert.match(facts[0], /Up next: Connection task/);
  assert.match(facts[0], /Shipped in 1.0.0/);
});
