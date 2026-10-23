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
