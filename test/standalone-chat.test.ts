import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";
import { uploadPhoto, pendingPhotos, discardPhoto, photoBytes } from "../src/photos.ts";
import { replyReference } from "../src/replies.ts";

// Load the existing frontend TS modules using Node, including its API parameter property.
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith("/lib/setup-stage.ts") && specifier === "@/lib/api")
      return next("./api.ts", context);
    if (context.parentURL?.endsWith("/lib/api.ts") && specifier === "./machines")
      return next("./machines.ts", context);
    return next(specifier, context);
  },
  load(url, context, next) {
    const result = next(url, context);
    return url.endsWith("/lib/api.ts")
      ? {
          ...result,
          format: "module",
          source: stripTypeScriptTypes(result.source.toString(), { mode: "transform" }),
        }
      : result;
  },
});
const { setupStage } = await import("../web/src/lib/setup-stage.ts");
hook.deregister();

const disconnected = {
  connection: () => null,
  catalog: () => null,
  call: () => {
    throw new Error("T3 must not be called for standalone chat");
  },
};
function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-standalone-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store, dir };
}

test("a configured Tot session opens chat without T3 authorization or discovery", () => {
  const state = {
    connection: null,
    discovery: null,
    selection: null,
    coordinator: {
      backend: "tot-provider",
      selection: { modelId: "saved-model" },
      session: { nativeThreadId: "native-thread" },
    },
  };
  assert.equal(setupStage(state), "ready");
  assert.equal(
    setupStage({ ...state, coordinator: { ...state.coordinator, selection: null } }),
    "model",
  );
  assert.equal(setupStage({ ...state, coordinator: null }), "connect");
});

test("local attachments upload, validate ownership and discard without T3", async (t) => {
  const { store, dir } = fixture(t);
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
  const { store, dir } = fixture(t);
  store.set("coordinator-backend", "tot-provider");
  store.set("provider-current-session", "tot-session");
  store.set("provider-session:tot-session", {
    id: "tot-session",
    epoch: "epoch",
    nativeThreadId: "native-thread",
    state: "idle",
    selection: { modelId: "saved-model" },
  });
  const provider = new ProviderCoordinator(
    store,
    disconnected,
    dir,
    "http://127.0.0.1:4317",
    () => {},
  );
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
  assert.equal(replyReference(store, disconnected, null, messageId).excerpt, "Hello");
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
  assert.equal(store.get(`photo:${photo.id}`).claimed, reply.id);
  assert.equal(provider.activity(work.id).items.length, 0);
  store.set(`message-source:${messageId}`, { backend: "tot-provider", sessionId: "wrong-session" });
  assert.throws(
    () => replyReference(store, disconnected, null, messageId),
    /matching saved session/,
  );
});
