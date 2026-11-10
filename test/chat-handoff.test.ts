import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { Connections } from "../src/connections.ts";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { TotChatRuntime } from "../src/chat/runtime.ts";
import { TotChatHandoff } from "../src/chat/handoff.ts";
import type { ChatHandoffRecord } from "../src/shared/settings.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-chat-handoff-"));
  const store = new Store(directory),
    roles = new Connections(store);
  const native = new ProviderCoordinator(
    store,
    roles.worker,
    directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  const chat = new T3ChatCoordinator(
    store,
    roles.worker,
    directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  const runtime = new TotChatRuntime(store, directory, directory);
  const handoff = new TotChatHandoff(store, roles, native, chat, runtime, () => {});
  t.after(() => {
    native.close();
    chat.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const selection = {
    environmentId: "native-environment",
    providerId: "configured",
    providerTitle: "Configured Codex",
    modelId: "saved-model",
    modelTitle: "Saved model",
    options: { reasoningEffort: "high" },
    runtimeMode: "approval-required",
  };
  store.set("chat-selection", selection);
  const projection = {
    thread: {
      id: "persistent-thread",
      projectId: "owned-project",
      modelSelection: chat.modelSelection(selection),
      runtimeMode: selection.runtimeMode,
    },
    runs: [],
    runtimeRequests: [],
    providerThreads: [],
  };
  t.mock.method(chat.rpc, "request", async (tag: string) => {
    assert.equal(tag, "orchestration.getThreadProjection");
    return projection;
  });
  return { store, chat, handoff, selection, projection, directory };
}

async function activeFixture(t: test.TestContext, background = false) {
  const f = fixture(t);
  t.mock.method(f.chat.rpc, "runtime", () => ({ environmentId: f.selection.environmentId }));
  await f.handoff.finishPrepared(record(f.selection));
  await f.handoff.activate({ epoch: "accepted-epoch", resume: false });
  if (background) {
    const parent = f.chat.requireSession();
    f.chat.saveSession({
      ...parent,
      id: "private-session",
      epoch: "private-epoch",
      threadId: "private-thread",
    });
    f.store.set("chat-background-parent", { sessionId: parent.id, epoch: parent.epoch });
    f.store.set("chat-background-session", "private-session");
  }
  return f;
}

test("pause revokes authority before holding both exact coordinator queues and retains history", async (t) => {
  const f = await activeFixture(t, true);
  const calls: unknown[] = [];
  f.store.set("test-unsent-input", { text: "Keep this draft" });
  f.store.set("preferences", { nickname: "Keep Tot's notes" });
  t.mock.method(f.chat, "command", async (command: any) => {
    assert.equal(f.chat.active(), false);
    assert.equal(f.store.get("coordinator-backend"), "paused");
    assert.equal(f.store.get("chat-handoff")?.phase, "paused");
    assert.equal(command.type, "queue.hold");
    calls.push(command);
  });
  await f.handoff.pause({ epoch: "accepted-epoch" });
  assert.deepEqual(
    calls.map((row: any) => row.threadId),
    ["persistent-thread", "private-thread"],
  );
  assert.deepEqual(
    f.store.get("chat-handoff")?.queueHolds?.map((row) => row.state),
    ["held", "held"],
  );
  assert.equal(f.chat.session()?.threadId, "persistent-thread");
  assert.equal(f.store.get("preferences")?.nickname, "Keep Tot's notes");
  assert.deepEqual(f.store.get("test-unsent-input"), { text: "Keep this draft" });
  await f.handoff.pause({ epoch: "accepted-epoch" });
  assert.equal(calls.length, 2, "accepted holds are not resent");
});

test("an uncertain pause stays revoked and retries the saved queue command after reopening", async (t) => {
  const f = await activeFixture(t);
  const calls: unknown[] = [];
  t.mock.method(f.chat, "command", async (command: any) => {
    assert.equal(f.chat.active(), false);
    calls.push(command);
    if (calls.length === 1) throw new Error("connection ended after native acceptance");
  });
  await assert.rejects(f.handoff.pause({ epoch: "accepted-epoch" }), /connection ended/);
  assert.equal(f.store.get("coordinator-backend"), "paused");
  assert.equal(f.store.get("chat-handoff")?.queueHolds?.[0]?.state, "pending");
  const reopened = new Store(f.directory);
  try {
    assert.deepEqual(
      reopened.get("chat-handoff")?.queueHolds,
      f.store.get("chat-handoff")?.queueHolds,
    );
  } finally {
    reopened.close();
  }
  let recovered!: () => void;
  const recovery = new Promise<void>((resolve) => {
    recovered = resolve;
  });
  const replacement = new TotChatHandoff(
    f.store,
    f.handoff.roles,
    f.handoff.native,
    f.chat,
    f.handoff.runtime,
    () => {
      if (f.store.get("chat-handoff")?.queueHolds?.[0]?.state === "held") recovered();
    },
  );
  replacement.recover();
  await recovery;
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(f.store.get("chat-handoff")?.queueHolds?.[0]?.state, "held");
  assert.equal(f.store.get("chat-handoff")?.error, undefined);
  assert.equal(f.chat.active(), false);
});

test("pause rejects a running private coordinator and never holds queues on a changed host", async (t) => {
  const f = await activeFixture(t, true);
  const background = f.chat.requireSession("private-session");
  f.chat.saveSession({ ...background, state: "running", activeRunId: "private-run" });
  let calls = 0;
  t.mock.method(f.chat, "command", async () => {
    calls++;
  });
  await assert.rejects(f.handoff.pause({ epoch: "accepted-epoch" }), /private coordination turn/);
  assert.equal(f.chat.active(), true);
  assert.equal(calls, 0);
  f.chat.saveSession(background);
  f.store.put("work", {
    id: "private-work",
    project_id: "__workspace__",
    coordinator_id: "private-coordinator",
    request: "Retain this accepted work",
    prompt: "Retain this accepted work",
    status: "running",
    created_at: "2026-11-09T00:00:00Z",
    updated_at: "2026-11-09T00:00:00Z",
  });
  f.store.set("work-source:private-work", {
    backend: "tot-t3",
    sessionId: background.id,
    epoch: background.epoch,
  });
  await assert.rejects(f.handoff.pause({ epoch: "accepted-epoch" }), /accepted Tot Chat work/);
  assert.equal(f.chat.active(), true);
  f.store.db.prepare("DELETE FROM work WHERE id=?").run("private-work");
  t.mock.method(f.chat.rpc, "runtime", () => ({ environmentId: "another-host" }));
  await assert.rejects(f.handoff.pause({ epoch: "accepted-epoch" }), /exact active epoch/);
  assert.equal(f.chat.active(), true);
  assert.equal(calls, 0);
});

test("a changed coordinator during queue acceptance cannot receive the former pause receipt", async (t) => {
  const f = await activeFixture(t);
  t.mock.method(f.chat, "command", async () => {
    f.chat.saveSession({ ...f.chat.requireSession(), epoch: "replacement-epoch" });
  });
  await assert.rejects(f.handoff.pause({ epoch: "accepted-epoch" }), /identity changed/);
  assert.equal(f.store.get("chat-handoff")?.queueHolds?.[0]?.state, "pending");
  assert.equal(f.chat.session()?.epoch, "replacement-epoch");
  assert.equal(f.chat.active(), false);
});

// Use the same stable selection fingerprint as the persisted migration record.
import { createHash } from "node:crypto";
const fingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
function record(selection: unknown): ChatHandoffRecord {
  return {
    epoch: "accepted-epoch",
    phase: "creating",
    createdAt: "2026-10-20T00:00:00Z",
    commandId: "same-create-command",
    selectionHash: fingerprint(selection),
    workIds: [],
    from: { backend: "legacy-t3" },
    to: {
      backend: "tot-t3",
      sessionId: "same-session",
      coordinatorId: "tot-t3:same-session",
      environmentId: "native-environment",
      projectId: "owned-project",
      threadId: "persistent-thread",
    },
  };
}

test("fresh source handoff activates the verified persistent target without replacing history or saved input", async (t) => {
  const f = fixture(t);
  t.mock.method(f.chat.rpc, "runtime", () => ({ environmentId: f.selection.environmentId }));
  f.store.set("preferences", { nickname: "Saved Tot", detailedReplies: true });
  f.store.set("test-unsent-input", { text: "Keep this draft" });
  f.store.put("messages", {
    id: "existing-message",
    project_id: "__workspace__",
    role: "user",
    text: "Keep this history",
    work_id: null,
    created_at: "2026-10-19T00:00:00Z",
  });
  const prepared = await f.handoff.finishPrepared(record(f.selection));
  assert.equal(prepared.phase, "acknowledged");
  assert.equal(f.chat.session("same-session")?.threadId, "persistent-thread");
  await f.handoff.activate({ epoch: "accepted-epoch", resume: false });
  assert.equal(f.store.get("chat-current-session"), "same-session");
  assert.equal(f.chat.session()?.epoch, "accepted-epoch");
  assert.equal(f.chat.session()?.threadId, "persistent-thread");
  assert.deepEqual(f.chat.session()?.selection, f.selection);
  assert.equal(f.store.all("messages")[0].text, "Keep this history");
  assert.equal(f.store.get("preferences")?.nickname, "Saved Tot");
  assert.deepEqual(f.store.get("test-unsent-input"), { text: "Keep this draft" });
  assert.equal(f.store.get("chat-handoff")?.phase, "active");
  const reopened = new Store(f.directory);
  try {
    assert.equal(reopened.get("chat-current-session"), "same-session");
    assert.equal(reopened.get("chat-session:same-session")?.threadId, "persistent-thread");
    assert.equal(reopened.all("messages")[0].text, "Keep this history");
    assert.deepEqual(reopened.get("test-unsent-input"), { text: "Keep this draft" });
  } finally {
    reopened.close();
  }
});

test("changed imported target and uncertain sends keep the prepared identity and source intact", async (t) => {
  const f = fixture(t);
  t.mock.method(f.chat.rpc, "runtime", () => ({ environmentId: f.selection.environmentId }));
  const original = record(f.selection);
  f.store.set("chat-handoff", original);
  f.projection.thread.id = "different-thread";
  await assert.rejects(f.handoff.finishPrepared(original), /exact imported conversation/);
  assert.equal(f.store.get("chat-current-session"), null);
  assert.deepEqual(f.store.get("chat-handoff"), original);
  f.store.set("worker-wake:uncertain", { phase: "uncertain" });
  assert.throws(() => f.handoff.assertNoUncertainty(), /uncertain deliveries/);
  assert.equal(f.store.get("chat-handoff")?.to.threadId, "persistent-thread");
});

test("provider setup preserves native update-check defaults and saved choices", async (t) => {
  for (const enabled of [true, false]) {
    await t.test(`checks ${enabled ? "on" : "off"}`, async (t) => {
      const f = fixture(t);
      const settings = { enableProviderUpdateChecks: enabled };
      const calls: string[] = [];
      f.store.set("selection", { ...f.selection, environmentId: "worker", providerId: "codex" });
      f.store.set("provider-selection", {
        profileId: "codex",
        modelId: "saved-model",
        serviceTier: "default",
        runtimeMode: "approval-required",
        selectionHash: "fixture",
      });
      f.store.set("provider-config", {
        executable: "/fixture/codex",
        executableSha256: "fixture",
        version: "1.0.0",
        home: f.directory,
        launchArgv: [],
        customModels: [],
        profileId: "codex",
        protocol: {},
        source: { kind: "fixture" },
      });
      t.mock.method(f.handoff.runtime, "install", async () => ({ upstreamCommit: "fixture" }));
      t.mock.method(f.chat.rpc, "provisionAuthorization", async () => {});
      t.mock.method(f.chat.rpc, "request", async (tag: string, input: any) => {
        calls.push(tag);
        if (tag === "server.updateSettings") Object.assign(settings, input.patch);
        return {};
      });
      t.mock.method(f.chat, "select", async () => {});
      t.mock.method(f.chat, "discover", async () => ({ providers: [] }));
      await f.handoff.setup();
      assert.ok(calls.includes("server.updateSettings"));
      assert.equal(settings.enableProviderUpdateChecks, enabled);
    });
  }
});

test("configured Tot setup does not reimport or validate the regular T3 provider profile", async (t) => {
  const f = fixture(t);
  f.store.set("chat-config", {
    providerId: "configured",
    source: "existing-Tot-authorized-CLI-profile",
  });
  t.mock.method(f.handoff.runtime, "install", async () => ({ upstreamCommit: "fixture" }));
  t.mock.method(f.chat.rpc, "provisionAuthorization", async () => {});
  t.mock.method(f.handoff.native, "configuration", () => {
    throw Error("Legacy profile must not be consulted");
  });
  t.mock.method(f.chat, "discover", async () => ({ providers: [] }));
  const result = await f.handoff.setup();
  assert.deepEqual(result.catalog, { providers: [] });
  assert.equal(f.store.get("chat-selection")?.providerId, "configured");
});
