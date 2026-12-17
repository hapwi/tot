import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import { nativeMessage, nativeProjection, nativeRun } from "./fixtures/native-projection.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import type { ChatProjection } from "../src/chat/contracts.ts";
import { preparedBriefForMessage, preparedBriefForId } from "../src/chat/developer-brief.ts";
import { ShipmentSettlement } from "../src/shipment-settlement.ts";
import type { ReleaseEvent } from "../native-viewers/src/lib/api.ts";

function fixture(t: test.TestContext) {
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  const session: ChatProviderSession = {
    backend: "tot-t3",
    id: "session",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "thread",
    projectId: "project",
    state: "idle",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "model",
      modelTitle: "Model",
      runtimeMode: "approval-required",
    },
  };
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", session.id);
  store.set("chat-session:session", session);
  store.set("chat-native-client-since", "2026-10-20T00:00:00Z");
  store.set("connection", { environmentId: "regular", credentialId: "credential" });
  store.set("discovery", {
    projects: [{ id: "project", title: "Project", workspaceRoot: "/project" }],
  });
  const recover = t.mock.method(chat, "recover", () => {});
  t.mock.method(chat, "refreshInstructions", async () => {});
  const old = nativeRun("old-run", "thread", "running", { userMessageId: "original" });
  chat.receiveRun(old);
  const original = nativeMessage("original", {
    role: "user",
    createdBy: "user",
    creationSource: "web",
    runId: old.id,
    text: "Fix the task",
    createdAt: "2026-10-20T01:00:00Z",
  });
  chat.adoptNativeMessage(original);
  const steer = nativeMessage("steer", {
    ...original,
    id: "steer",
    text: 'Keep this scoped\n\n<tot-task-reference>{"taskId":"original","threadIds":["worker"]}</tot-task-reference>',
    createdAt: "2026-10-20T01:00:01Z",
  });
  chat.adoptNativeMessage(steer);
  const current = nativeMessage("current", {
    ...original,
    id: "current",
    runId: "current-run",
    text: "Continue with the accepted correction",
    createdAt: "2026-10-20T02:00:00Z",
  });
  const projection = nativeProjection({
    runs: [
      { ...old, status: "completed" },
      nativeRun("current-run", "thread", "running", { userMessageId: current.id }),
    ],
    messages: [original, steer, current],
  });
  const read = t.mock.method(chat.rpc, "request", async () => projection);
  const replay = () => {
    chat.receive({ kind: "snapshot", snapshotSequence: 102, projection });
    chat.receive({ kind: "synchronized" });
  };
  return { store, chat, projection, steer, current, read, recover, replay };
}

test("a historical task-reference steer cannot disconnect current-session control on replay", async (t) => {
  const { store, chat, current, replay } = fixture(t);
  // Existing alpha.8 receipts predate the raw native message fingerprint.
  const old = store.get("provider-input:steer")!;
  const legacy = { ...old };
  Reflect.deleteProperty(legacy, "nativeMessageSha256");
  store.set("provider-input:steer", legacy);
  replay();
  replay();
  assert.equal(chat.synchronized, true);
  assert.equal(store.get("chat-cursor:session"), 102);
  assert.equal(chat.work("steer").request, "Keep this scoped");
  assert.equal(store.get("message-task:steer")?.taskId, "original");
  assert.equal(chat.requireSession().activeInputId, current.id);
  assert.equal(chat.requireSession().activeRunId, "current-run");
  const context = await chat.tool("session", "tot_context", { kind: "current" });
  assert.ok(context && typeof context === "object" && "sourceWorkId" in context);
  assert.equal(context.sourceWorkId, current.id);
  const brief = await chat.tool("session", "tot_prepare_brief", {
    projectId: "project",
    intendedBehavior: "Repair the accepted task",
    context: "Continue the same saved conversation",
    acceptanceCriteria: ["Retain exact ownership"],
  });
  assert.ok(brief && typeof brief === "object" && "sourceWorkId" in brief && "runId" in brief);
  assert.equal(brief.sourceWorkId, current.id);
  assert.equal(brief.runId, "current-run");
  assert.equal(
    "message" in brief,
    false,
    "the model receives a brief reference, not its serialized contract",
  );
  const saved = preparedBriefForId(store, (brief as any).briefId);
  assert.match(saved.message, /Done when\n- Retain exact ownership/);
  assert.equal(preparedBriefForMessage(store, saved.message)?.content, saved.message);
  await assert.rejects(
    chat.tool("session", "tot_outcome", {
      status: "completed",
      evidence: "No worker was dispatched.",
    }),
    /No accepted project work/,
  );
  store.set("workers:current", [
    {
      environmentId: "regular",
      threadId: "worker",
      runId: "worker-run",
      projectId: "project",
      status: "completed",
    },
  ]);
  seedTaskEvidence(store, "current", store.get("workers:current", [])[0]);
  t.mock.method(chat.worker, "call", async () => ({
    thread: {
      threadId: "worker",
      projectId: "project",
      latestRunId: "worker-run",
      activeRunId: null,
      pendingRequestCount: 0,
    },
    recentRuns: [{ runId: "worker-run", status: "completed" }],
  }));
  const external: string[] = [];
  const settlement = new ShipmentSettlement(store, chat.worker);
  t.mock.method(chat.worker, "call", async (name: string) => {
    external.push(name);
    return {
      thread: {
        threadId: "worker",
        projectId: "project",
        latestRunId: "worker-run",
        activeRunId: null,
        pendingRequestCount: 0,
      },
      recentRuns: [{ runId: "worker-run", status: "completed" }],
    };
  });
  store.set("release-events", [
    { id: "historic", workId: "historic-task", projectId: "project", status: "shipped" },
  ] as ReleaseEvent[]);
  store.set("release-source:historic", {
    environmentId: "regular",
    threadId: "historic-thread",
    runId: "historic-run",
    itemId: "historic-result",
  });
  chat.shipmentSettlement = settlement;
  t.after(() => settlement.close());
  const outcome = await chat.tool("session", "tot_outcome", {
    status: "completed",
    evidence: "The exact accepted worker delivered the correction.",
  });
  assert.deepEqual(outcome, { recorded: true, status: "completed" });
  await settlement.flush();
  assert.deepEqual(external, ["t3_thread_read"], "only the accepted worker is read");
  assert.equal(store.get("shipment-settlement-due:historic"), null);
  assert.equal(store.get("shipment-settlement:historic"), null);
});

test("replayed steering still rejects changed native payloads and run identities", (t) => {
  const { chat, steer, replay } = fixture(t);
  replay();
  for (const changed of [
    { ...steer, text: "Changed request" },
    { ...steer, text: steer.text.replace('"worker"', '"foreign-worker"') },
    { ...steer, runId: "current-run" },
  ])
    assert.throws(() => chat.receiveMessage(changed), /steering acknowledgement changed/);
});

test("a late native steer promoted to its own V2 run survives reconnect and replay", async (t) => {
  const { chat, store, projection, steer, current, replay } = fixture(t);
  projection.runs = [
    { ...projection.runs[0], status: "completed", ordinal: 1 },
    nativeRun("followup-run", "thread", "completed", { userMessageId: steer.id, ordinal: 2 }),
    { ...projection.runs[1], ordinal: 3 },
  ];
  projection.messages = projection.messages.map((message) =>
    message.id === steer.id ? { ...message, runId: "followup-run" } : message,
  );
  replay();
  replay();
  assert.equal(chat.synchronized, true);
  assert.equal(store.get("provider-input:steer")?.runId, "followup-run");
  assert.equal(store.get("provider-input:steer")?.delivery, "start");
  assert.equal(store.get("work-source:steer")?.primaryMessageId, steer.id);
  assert.equal(chat.work(steer.id).run_id, "followup-run");
  assert.equal(store.get("message-task:steer")?.taskId, "original");
  assert.equal(chat.requireSession().activeInputId, current.id);
  assert.equal(chat.requireSession().activeRunId, "current-run");
  const context = await chat.tool("session", "tot_context", { kind: "current" });
  assert.equal((context as { sourceWorkId: string }).sourceWorkId, current.id);
});

test("replaying a promoted gateway steer lets Main drain its saved messages", async (t) => {
  const { chat, store, projection, recover } = fixture(t);
  const submitCommand = t.mock.method(chat, "command", async () => ({ sequence: 10 }));
  const old = projection.runs[0];
  const followupId = "gateway-followup-01";
  const pendingId = "gateway-pending-001";
  const stoppedId = "gateway-stopped-001";
  chat.synchronized = true;
  await chat.submit("Finish this follow-up", followupId);
  const message = nativeMessage(followupId, {
    text: "Finish this follow-up",
    runId: old.id,
  });
  chat.receiveMessage(message);
  chat.receiveRun({ ...old, status: "waiting" });

  chat.synchronized = false;
  await chat.submit("This is still queued", pendingId);
  await chat.submit("Do not dispatch this", stoppedId);
  const stop = { requestedAt: message.createdAt, completed: true };
  store.set(`stop:${stoppedId}`, stop);
  const next = nativeRun("followup-run", "thread", "queued", {
    userMessageId: followupId,
    ordinal: 2,
  });
  const events = [
    { type: "run.created", payload: next },
    { type: "message.updated", payload: { ...message, runId: next.id } },
    { type: "run.updated", payload: { ...old, status: "completed" } },
    { type: "run.updated", payload: { ...next, status: "starting" } },
    { type: "run.updated", payload: { ...next, status: "completed" } },
  ] as const;
  for (const [i, event] of events.entries()) {
    chat.receive({
      kind: "event",
      sequence: 11 + i,
      event: { ...event, id: `event-${i}`, threadId: "thread", occurredAt: message.createdAt },
    });
    if (i === 0) assert.equal(chat.requireSession().activeRunId, old.id);
  }
  assert.equal(store.get("chat-cursor:session"), 15);
  assert.equal(chat.requireSession().state, "idle");
  assert.equal(store.get(`provider-input:${followupId}`)?.runId, next.id);
  assert.equal(store.get(`provider-input:${followupId}`)?.commandSequence, 10);
  assert.equal(chat.work(followupId).status, "completed");

  chat.subscription = true;
  recover.mock.restore();
  chat.receive({ kind: "synchronized" });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(chat.synchronized, true);
  assert.deepEqual(store.get(`stop:${stoppedId}`), stop);
  assert.deepEqual(
    submitCommand.mock.calls.map(({ arguments: [command] }) =>
      command?.type === "message.dispatch" ? command.messageId : command?.type,
    ),
    [followupId, pendingId],
    "only the eligible saved message is sent, with no second dispatch of the accepted steer",
  );
});

test("a live V2 follow-up retains its request and cannot rebind across source boundaries", (t) => {
  const { chat, store, steer } = fixture(t);
  const prior = { ...store.get("chat-run:session:old-run")!, status: "completed" };
  store.set("chat-run:session:old-run", prior);
  const run = nativeRun("followup-run", "thread", "running", {
    userMessageId: steer.id,
    ordinal: 2,
  });
  const source = store.get("work-source:steer")!;
  for (const patch of [
    { epoch: "foreign" },
    { environmentId: "foreign" },
    { threadId: "foreign" },
  ]) {
    store.set("work-source:steer", { ...source, ...patch });
    assert.throws(() => chat.receiveRun(run), /run acceptance changed/);
    assert.equal(store.get("provider-input:steer")?.runId, "old-run");
  }
  store.set("work-source:steer", source);
  store.set("chat-run:session:old-run", { ...prior, status: "running" });
  assert.throws(() => chat.receiveRun(run), /run acceptance changed/);
  store.set("chat-run:session:old-run", prior);
  chat.receiveMessage({ ...steer, runId: run.id });
  assert.equal(store.get("provider-input:steer")?.runId, "old-run");
  chat.receiveRun(run);
  assert.equal(store.get("chat-retained-request:steer")?.runId, run.id);
  chat.receiveMessage({ ...steer, runId: run.id });
  assert.equal(chat.requireSession().activeInputId, steer.id);
  assert.equal(chat.requireSession().activeRunId, run.id);
  assert.equal(store.get("provider-input:steer")?.delivery, "start");
  chat.synchronized = true;
  chat.source({ workId: steer.id, coordinatorRunId: run.id });
  store.set("stop:steer", true);
  assert.throws(() => chat.source({ workId: steer.id, coordinatorRunId: run.id }), /exact active/);
});

test("recovered control retains exact source, stop, child and synchronization gates", async (t) => {
  const { store, chat, projection, replay, read } = fixture(t);
  replay();
  const binding = { workId: "current", sourceWorkId: "current", coordinatorRunId: "current-run" };
  const source = store.get("work-source:current")!;
  for (const patch of [
    { environmentId: "foreign" },
    { threadId: "foreign" },
    { runId: "old-run" },
  ]) {
    store.set("work-source:current", { ...source, ...patch });
    assert.throws(() => chat.source(binding), /exact active/);
    store.set("work-source:current", source);
  }
  for (const key of ["stop:current", "stopped-run:current-run"] as const) {
    store.set(key, true);
    assert.throws(() => chat.source(binding), /exact active/);
    store.set(key, false);
  }
  const session = chat.requireSession();
  chat.saveSession({ ...session, nativeChildGate: true });
  assert.throws(() => chat.source(binding), /exact active/);
  chat.saveSession(session);
  chat.synchronized = false;
  assert.throws(() => chat.source(binding), /exact active/);
  chat.synchronized = true;
  const authority = chat.source(binding);
  read.mock.mockImplementation(
    async () =>
      ({ ...projection, thread: { ...projection.thread, id: "foreign" } }) as ChatProjection,
  );
  await assert.rejects(authority.verify(), /source run is no longer live/);
  store.set("work-source:current", { ...source, messageId: "changed" });
  assert.throws(() => authority.assertCurrent(), /exact active/);
});

test("an update continuation retains the original foreground requests and ignores replayed shutdown cancellation", async (t) => {
  const f = fixture(t);
  const { chat, store } = f;
  const session = chat.requireSession();
  const resumed = nativeRun("resumed", "thread", "running", {
    ordinal: 2,
    userMessageId: "message:restart-continuation:old-run",
    restartContinuationOfRunId: "old-run",
  });
  store.set("chat-update-pause", {
    environmentId: "tot",
    runs: [{ threadId: "thread", runId: "old-run" }],
  } as never);
  const cut = { ...f.projection.runs[0], status: "cancelled" as const };
  f.projection.runs = [cut, resumed];
  f.projection.messages = f.projection.messages.filter((message) => message.id !== "current");
  chat.saveSession({
    ...session,
    activeRunId: "old-run",
    activeInputId: "original",
    state: "running",
  });
  f.replay();
  f.replay();
  assert.equal(store.all("work", "id=?", "original")[0].run_id, "resumed");
  assert.equal(store.all("work", "id=?", "steer")[0].run_id, "resumed");
  assert.equal(store.get("provider-input:original")?.restartSources?.[0].messageId, "original");
  assert.equal(
    store.get("chat-message-work:session:message:restart-continuation:old-run"),
    "original",
  );
  assert.equal(store.get("stopped-run:old-run"), null);
  assert.equal(chat.requireSession().activeRunId, "resumed");
  assert.equal(store.all("work", "id=?", "original")[0].request, "Fix the task");
});

test("shutdown cancellation stays recovering while the native continuation is pending", (t) => {
  const f = fixture(t),
    session = f.chat.requireSession();
  f.store.set("chat-update-pause", {
    environmentId: "tot",
    runs: [{ threadId: "thread", runId: "old-run" }],
  } as never);
  f.chat.saveSession({
    ...session,
    activeRunId: "old-run",
    activeInputId: "original",
    state: "running",
  });
  f.projection.runs = [{ ...f.projection.runs[0], status: "cancelled" }];
  f.projection.messages = f.projection.messages.filter((message) => message.id !== "current");
  f.replay();
  assert.equal(f.store.all("work", "id=?", "original")[0].status, "recovering");
  assert.equal(f.chat.requireSession().state, "unverified");
  assert.equal(f.chat.requireSession().activeRunId, "old-run");
  assert.equal(f.store.get("stopped-run:old-run"), null);
});

test("a live waiting run can deliver tools while genuine pending input still blocks it", async (t) => {
  const { chat, projection, replay } = fixture(t);
  projection.runs.find((run) => run.id === "current-run")!.status = "waiting";
  replay();
  assert.equal(chat.requireSession().state, "waiting");
  const binding = { workId: "current", sourceWorkId: "current", coordinatorRunId: "current-run" };
  const authority = chat.source(binding);
  await authority.verify(projection);
  const pending = t.mock.method(chat, "blockingPending", () => [{ blocking: true }] as never);
  assert.throws(() => chat.source(binding), /exact active/);
  pending.mock.restore();
  chat.saveSession({ ...chat.requireSession(), state: "unverified" });
  assert.throws(() => chat.source(binding), /exact active/);
});
