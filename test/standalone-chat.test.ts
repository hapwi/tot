import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { T3 } from "../src/t3.ts";
import { runtimeSource } from "../src/runtime-source.ts";
import type { CoordinatorStatus } from "../web/src/lib/api.ts";
import type { NativeProviderSession } from "../src/shared/settings.ts";
import { Store } from "../src/store.ts";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";
import { uploadPhoto, pendingPhotos, discardPhoto, photoBytes } from "../src/photos.ts";
import { replyReference } from "../src/replies.ts";

// Resolve the frontend aliases and load emitted JavaScript in Node.
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith("/lib/setup-stage.ts") && specifier === "@/lib/api")
      return next("./api.ts", context);
    if (context.parentURL?.endsWith("/lib/api.ts") && specifier === "./machines")
      return next("./machines.ts", context);
    if (context.parentURL?.endsWith("/lib/api.ts") && specifier.endsWith("/shared/companion.js"))
      return next(specifier.replace(/\.js$/, ".ts"), context);
    return next(specifier, context);
  },
  load(url, context, next) {
    const result = next(url, context);
    if (!url.endsWith("/lib/api.ts")) return result;
    assert.ok(result.source != null);
    return { ...result, format: "module", source: runtimeSource(result.source.toString()) };
  },
});
const { setupStage } = await import("../web/src/lib/setup-stage.ts");
hook.deregister();

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-standalone-"));
  const store = new Store(dir),
    disconnected = new T3(store);
  t.mock.method(disconnected, "call", async () => {
    throw new Error("T3 must not be called for standalone chat");
  });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store, dir, disconnected };
}

test("a configured Tot session opens chat without T3 authorization or discovery", () => {
  const coordinator: CoordinatorStatus = {
    backend: "tot-provider",
    config: null,
    catalog: null,
    handoff: null,
    pending: [],
    workerStream: { authenticated: false, state: { phase: "disconnected" } },
    selection: {
      profileId: "fixture",
      modelId: "saved-model",
      effort: "high",
      serviceTier: "auto",
      runtimeMode: "approval-required",
    },
    session: {
      id: "session",
      epoch: "fixture",
      state: "idle",
      instructionHash: "fixture",
      nativeThreadId: "native-thread",
    },
  };
  const state = {
    connection: null,
    discovery: null,
    selection: null,
    coordinator,
  };
  assert.equal(setupStage(state), "ready");
  assert.equal(
    setupStage({ ...state, coordinator: { ...state.coordinator, selection: null } }),
    "model",
  );
  assert.equal(setupStage({ ...state, coordinator: null }), "connect");
  assert.equal(setupStage({ ...state, coordinator: null, projectExecution: "tot" }), "model");
  const paused = {
    ...coordinator,
    backend: "paused" as const,
    session: { ...coordinator.session!, threadId: "owned-thread" },
  };
  assert.equal(setupStage({ ...state, coordinator: paused, projectExecution: "tot" }), "ready");
  assert.equal(
    setupStage({ ...state, coordinator: { ...paused, session: null }, projectExecution: "tot" }),
    "model",
  );
  assert.equal(
    setupStage({
      ...state,
      coordinator: { ...paused, backend: "tot-t3" },
      projectExecution: "tot",
    }),
    "ready",
  );
});

test("local attachments upload, validate ownership and discard without T3", async (t) => {
  const { store, dir, disconnected } = fixture(t);
  const photo = await uploadPhoto(
    disconnected,
    store,
    dir,
    "text/plain",
    "notes.txt",
    Buffer.from("Local notes"),
    "tot-session",
  );
  assert.equal(photoBytes(store, photo.id).bytes.toString(), "Local notes");
  assert.equal(pendingPhotos(store, [photo.id], disconnected, "tot-session").length, 1);
  assert.throws(() => pendingPhotos(store, [photo.id], disconnected, "other-session"), /expired/);
  assert.throws(() => pendingPhotos(store, [photo.id], disconnected), /expired/);
  await assert.rejects(discardPhoto(disconnected, store, photo.id, "other-session"), /own unsent/);
  await discardPhoto(disconnected, store, photo.id, "tot-session");
  assert.equal(store.get(`photo:${photo.id}`), null);
});

test("standalone messages, saved replies and activity retain their native session ownership", async (t) => {
  const { store, dir, disconnected } = fixture(t);
  store.set("coordinator-backend", "tot-provider");
  store.set("provider-current-session", "tot-session");
  store.set("provider-session:tot-session", {
    id: "tot-session",
    backend: "tot-provider",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    epoch: "epoch",
    nativeThreadId: "native-thread",
    state: "idle",
    selection: {
      profileId: "fixture",
      modelId: "saved-model",
      serviceTier: "auto",
      runtimeMode: "approval-required",
      selectionHash: "fixture",
    },
  } satisfies NativeProviderSession);
  const provider = new ProviderCoordinator(
    store,
    disconnected,
    dir,
    "http://127.0.0.1:4317",
    () => {},
  );
  t.after(() => provider.close());
  provider.closed = true; // Inspect submission without launching a real model turn.
  const work = await provider.submit("Hello Tot", "standalone-request-001");
  const messageId = "native-answer";
  store.put("messages", {
    id: messageId,
    project_id: "__workspace__",
    role: "assistant",
    text: "Hello",
    work_id: work.id,
    created_at: new Date().toISOString(),
  });
  store.set(`message-source:${messageId}`, { backend: "tot-provider", sessionId: "tot-session" });
  store.set(`work-worker-environment:${work.id}`, "previous-t3-environment");
  const reference = replyReference(store, disconnected, null, messageId);
  assert.ok(reference?.kind === "message");
  assert.equal(reference.excerpt, "Hello");
  const photo = await uploadPhoto(
    disconnected,
    store,
    dir,
    "text/plain",
    "notes.txt",
    Buffer.from("Notes"),
    "tot-session",
  );
  const reply = await provider.submit(
    "Use these notes",
    "standalone-request-002",
    [photo.id],
    messageId,
  );
  assert.equal(store.get(`photo:${photo.id}`)?.claimed, reply.id);
  assert.equal(provider.activity(work.id).items.length, 0);
  store.set(`message-source:${messageId}`, { backend: "tot-provider", sessionId: "wrong-session" });
  assert.throws(
    () => replyReference(store, disconnected, null, messageId),
    /matching saved session/,
  );
});
