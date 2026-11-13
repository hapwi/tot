import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Pairing } from "../src/pairing.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import type { ChatProviderSession, InputReceipt } from "../src/shared/settings.ts";
import { WorkArea } from "../src/work-area.ts";
import { NativeWebClient } from "../src/chat/web-client.ts";
import {
  nativeDispatchReference,
  nativeInputReference,
  linkNativeInput,
  nativeFollowUpDefault,
} from "../web/src/lib/native-input-link.ts";

function fixture(t: test.TestContext) {
  const { store, worker, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  store.set("connection", { environmentId: "regular" });
  const session: ChatProviderSession = {
    id: "session",
    backend: "tot-t3",
    epoch: "fixture",
    environmentId: "native",
    threadId: "tot-chat:existing",
    projectId: "project",
    state: "idle",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: {
      providerId: "fixture",
      providerTitle: "Fixture",
      modelId: "fixture",
      modelTitle: "Fixture",
    },
  };
  t.mock.method(chat, "session", () => session);
  const pairing = new Pairing(store, {
    endpoint: "http://localhost:4317",
    localOrigins: new Set(["http://localhost:4317"]),
  });
  const client = new NativeWebClient(store, chat, pairing, new Set());
  t.after(() => client.close());
  t.mock.method(client, "check", () => ({
    environmentId: "native",
    deviceId: null,
    expiresAt: "2099-01-01T00:00:00Z",
  }));
  const workArea = new WorkArea(store, worker, "http://localhost:4317");
  return { store, session, client, workArea };
}

test("the native messageId reaches SQLite and its originating work area without resubmission", async (t) => {
  const { store, session, client, workArea } = fixture(t);
  const messageId = "cc98707b-c13f-4dbd-8491-a953d04bddcd";
  // This was the actual old adapter shape: native startTurn supplies messageId, not id.
  const command = {
    environmentId: "native",
    input: {
      threadId: session.threadId,
      message: { role: "user", messageId, text: "Keep the accepted message" },
    },
  };
  assert.throws(
    () => client.associateInput({ headers: {} }, command.input.message, { device: null }, workArea),
    /accepted message identifier is missing/,
  );
  const reference = nativeDispatchReference(command);
  assert.ok(reference);
  const input = nativeInputReference(reference, session);
  assert.ok(input);
  assert.equal(input.id, messageId);
  store.db
    .prepare("INSERT INTO messages VALUES (?,?,?,?,?,?)")
    .run(
      messageId,
      "project",
      "user",
      command.input.message.text,
      messageId,
      new Date().toISOString(),
    );
  const { clientToken } = workArea.register({ visible: true }, {});
  const calls: string[] = [];
  const dependencies: Parameters<typeof linkNativeInput>[1] = {
    clientToken: async () => clientToken,
    post: async (path, body) => {
      calls.push(path);
      return client.associateInput({ headers: {} }, body, { device: null }, workArea);
    },
  };
  assert.equal(await linkNativeInput(input, dependencies), null);
  const binding = store.get(`work-client:${messageId}`);
  assert.ok(binding);
  assert.equal(binding.clientId, workArea.session(clientToken, {}).clientId);
  assert.equal(binding.environmentId, "regular");
  assert.equal(await linkNativeInput(input, dependencies), null);
  assert.deepEqual(store.get(`work-client:${messageId}`), binding);
  assert.deepEqual(calls, ["/api/chat/input-client", "/api/chat/input-client"]);
  assert.equal(store.all("messages").length, 1);
  assert.equal(store.all("messages")[0].text, command.input.message.text);
  for (const id of [undefined, null, {}, [], 2, ""])
    assert.throws(
      () => client.associateInput({ headers: {} }, { ...input, id }, { device: null }, workArea),
      /accepted message identifier is missing/,
    );
  assert.equal(nativeInputReference({ ...reference, environmentId: "other" }, session), null);
  assert.equal(nativeInputReference({ ...reference, threadId: "other" }, session), null);
});

test("a window whose work-area registration lapsed (iOS suspension) still links its own accepted message, once", async (t) => {
  const { store, session, client, workArea } = fixture(t);
  const messageId = "655eeb26-ec08-406c-ba3d-e7c7bfee181e";
  store.put("work", {
    id: messageId,
    project_id: "project",
    coordinator_id: "tot",
    request: "Question",
    prompt: "",
    status: "running",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
  });
  let token = workArea.register({ visible: true }, {}).clientToken;
  const window = workArea.session(token, {});
  window.registeredAt = Date.now() - 60000;
  // The phone suspended the page: no heartbeat renewed the 30s registration before the send.
  window.expiresAt = Date.now() - 1;
  store.set(`provider-input:${messageId}`, {
    id: messageId,
    workId: messageId,
    phase: "accepted",
    kind: "user",
    createdAt: "2026-10-20",
    nativeClient: true,
    sessionId: session.id,
    observedAt: new Date(Date.now() - 1000).toISOString(),
  } satisfies InputReceipt);
  // totClientToken() re-registers with the token the page still holds before posting the link.
  const dependencies: Parameters<typeof linkNativeInput>[1] = {
    clientToken: async () =>
      (token = workArea.register({ clientToken: token, visible: true }, {}).clientToken),
    post: async (_path, body) =>
      client.associateInput({ headers: {} }, body, { device: null }, workArea),
  };
  const input = { id: messageId, environmentId: session.environmentId, threadId: session.threadId };
  assert.equal(await linkNativeInput(input, dependencies), null);
  assert.deepEqual(store.get(`work-client:${messageId}`), {
    clientId: window.clientId,
    nativePreview: false,
    bootId: workArea.bootId,
    environmentId: "regular",
  });
  assert.equal(await linkNativeInput(input, dependencies), null);
  // A newer window sees no warning while the owner is live, and cannot adopt the message once the owner lapses.
  const newer = workArea.register({ visible: true }, {}).clientToken;
  const linkFromNewer = { ...dependencies, clientToken: async () => newer };
  assert.equal(await linkNativeInput(input, linkFromNewer), null);
  window.expiresAt = Date.now() - 1;
  assert.equal(
    await linkNativeInput(input, linkFromNewer),
    null,
    "retained window ownership is not a message failure or a task link",
  );
  assert.equal(store.get(`work-client:${messageId}`)?.clientId, window.clientId);
});

test("linkage transport failure permits a quiet link-only retry with the same accepted message identity", async () => {
  const input = {
    id: "cc98707b-c13f-4dbd-8491-a953d04bddcd",
    environmentId: "native",
    threadId: "existing",
  };
  const calls: { path: string; body: object }[] = [];
  let unavailable = true;
  const dependencies: Parameters<typeof linkNativeInput>[1] = {
    clientToken: async () => "window",
    post: async (path, body) => {
      calls.push({ path, body });
      if (unavailable) throw Error("Work area disconnected");
    },
  };
  const failure = await linkNativeInput(input, dependencies);
  assert.ok(failure?.retry);
  assert.deepEqual(
    { retry: failure.retry, detail: failure.detail },
    { retry: true, detail: "Work area disconnected" },
  );
  unavailable = false;
  assert.equal(await linkNativeInput(failure.input, dependencies), null);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(
    calls.every((call) => call.path === "/api/chat/input-client"),
    true,
  );
});

test("Tot overrides a saved Queue default before T3 resolves dispatch, retaining its compaction and explicit queue rules", async (t) => {
  const source = await readFile(
    new URL("../backend/packages/client-runtime/src/state/composerDispatch.ts", import.meta.url),
    "utf8",
  );
  const directory = await mkdtemp(join(tmpdir(), "tot-native-dispatch-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "composerDispatch.ts");
  await writeFile(path, source);
  const { resolveComposerDispatchMode } = await import(pathToFileURL(path).href);
  const activeTurnDefault = nativeFollowUpDefault("tot-chat:existing", "queue");
  assert.equal(
    resolveComposerDispatchMode({ running: true, alternateModifier: false, activeTurnDefault }),
    "steer",
  );
  assert.equal(
    resolveComposerDispatchMode({ running: true, alternateModifier: true, activeTurnDefault }),
    "queue",
  );
  assert.equal(
    resolveComposerDispatchMode({
      running: true,
      alternateModifier: false,
      activeTurnDefault,
      canSteer: false,
    }),
    "queue",
  );
  assert.equal(
    resolveComposerDispatchMode({ running: false, alternateModifier: false, activeTurnDefault }),
    "auto",
  );
  assert.equal(nativeFollowUpDefault("mcp:worker", "queue"), "queue");
});

test("device provenance can be pinned before native acceptance without creating work", (t) => {
  const { store, session, client, workArea } = fixture(t);
  const first = workArea.register({ visible: true }, {});
  const input = {
    id: "ed0d1a34-d814-4602-8c37-891f34b5664d",
    environmentId: session.environmentId,
    threadId: session.threadId,
  };
  assert.deepEqual(
    client.associateInput(
      { headers: {} },
      { ...input, clientToken: first.clientToken },
      { device: null },
      workArea,
    ),
    { associated: true },
  );
  const binding = store.get(`work-client:${input.id}`);
  assert.ok(binding);
  assert.equal(store.all("work", "id=?", input.id).length, 0);
  assert.equal(store.all("messages").length, 0);
  const other = workArea.register({ visible: true }, {});
  client.associateInput(
    { headers: {} },
    { ...input, clientToken: other.clientToken },
    { device: null },
    workArea,
  );
  assert.deepEqual(
    store.get(`work-client:${input.id}`),
    binding,
    "another window cannot silently replace the source of an accepted retry",
  );
});
