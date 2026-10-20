import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { Store } from "../src/store.ts";
import { WorkArea } from "../src/work-area.ts";
import { NativeWebClient } from "../src/chat/web-client.ts";
import {
  nativeDispatchReference,
  nativeInputReference,
  linkNativeInput,
  nativeFollowUpDefault,
} from "../web/src/lib/native-input-link.ts";
import type { SQLInputValue } from "node:sqlite";

test("the native messageId reaches SQLite and its originating work area without resubmission", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-input-boundary-"));
  const store = new Store(directory);
  t.after(async () => {
    store.db.close();
    await rm(directory, { recursive: true, force: true });
  });
  const messageId = "cc98707b-c13f-4dbd-8491-a953d04bddcd";
  const session = { id: "session", environmentId: "native", threadId: "tot-chat:existing" };
  const work = (id: SQLInputValue) => store.all("work", "id=?", id)[0];
  // This was the actual old adapter shape: native startTurn supplies messageId, not id.
  const command = {
    environmentId: "native",
    input: {
      threadId: session.threadId,
      message: { role: "user", messageId, text: "Keep the accepted message" },
    },
  };
  assert.throws(() => work(command.input.message.id), /cannot be bound to SQLite parameter 1/);
  const reference = nativeDispatchReference(command);
  const input = nativeInputReference(reference, session);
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
  const workArea = new WorkArea(
    store,
    { connection: () => ({ environmentId: "regular" }) },
    "http://localhost:4317",
  );
  const { clientToken } = workArea.register({ visible: true }, {});
  const client = Object.create(NativeWebClient.prototype);
  Object.assign(client, {
    store,
    chat: { session: () => session, work },
    check: () => ({ environmentId: "native" }),
  });
  const calls: unknown = [];
  const dependencies = {
    clientToken: async () => clientToken,
    post: async (path, body) => {
      calls.push(path);
      return client.associateInput({}, body, {}, workArea);
    },
  };
  assert.equal(await linkNativeInput(input, dependencies), null);
  const binding = store.get(`work-client:${messageId}`);
  assert.equal(binding.clientId, workArea.session(clientToken, {}).clientId);
  assert.equal(binding.environmentId, "regular");
  assert.equal(await linkNativeInput(input, dependencies), null);
  assert.deepEqual(store.get(`work-client:${messageId}`), binding);
  assert.deepEqual(calls, ["/api/chat/input-client", "/api/chat/input-client"]);
  assert.equal(store.all("messages").length, 1);
  assert.equal(store.all("messages")[0].text, command.input.message.text);
  for (const id of [undefined, null, {}, [], 2, ""])
    assert.throws(
      () => client.associateInput({}, { ...input, id }, {}, workArea),
      /accepted message identifier is missing/,
    );
  assert.equal(nativeInputReference({ ...reference, environmentId: "other" }, session), null);
  assert.equal(nativeInputReference({ ...reference, threadId: "other" }, session), null);
});

test("a window whose work-area registration lapsed (iOS suspension) still links its own accepted message, once", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-input-lapse-"));
  const store = new Store(directory);
  t.after(async () => {
    store.db.close();
    await rm(directory, { recursive: true, force: true });
  });
  const session = { id: "session", environmentId: "native", threadId: "tot-chat:existing" };
  const messageId = "655eeb26-ec08-406c-ba3d-e7c7bfee181e";
  const workArea = new WorkArea(
    store,
    { connection: () => ({ environmentId: "regular" }) },
    "http://localhost:4317",
  );
  let token = workArea.register({ visible: true }, {}).clientToken;
  const window = workArea.clients.get(token);
  window.registeredAt = Date.now() - 60000;
  // The phone suspended the page: no heartbeat renewed the 30s registration before the send.
  window.expiresAt = Date.now() - 1;
  store.set(`provider-input:${messageId}`, {
    nativeClient: true,
    sessionId: session.id,
    observedAt: new Date(Date.now() - 1000).toISOString(),
  });
  const client = Object.create(NativeWebClient.prototype);
  Object.assign(client, {
    store,
    chat: { session: () => session, work: (id: string) => (id === messageId ? { id } : null) },
    check: () => ({ environmentId: "native" }),
  });
  // totClientToken() re-registers with the token the page still holds before posting the link.
  const dependencies = {
    clientToken: async () =>
      (token = workArea.register({ clientToken: token, visible: true }, {}).clientToken),
    post: async (_path, body) => client.associateInput({}, body, {}, workArea),
  };
  const input = { id: messageId, environmentId: session.environmentId, threadId: session.threadId };
  assert.equal(await linkNativeInput(input, dependencies), null);
  assert.deepEqual(store.get(`work-client:${messageId}`), {
    clientId: window.clientId,
    bootId: workArea.bootId,
    environmentId: "regular",
  });
  assert.equal(await linkNativeInput(input, dependencies), null);
  // A newer window sees no warning while the owner is live, and cannot adopt the message once the owner lapses.
  const newer = workArea.register({ visible: true }, {}).clientToken;
  const linkFromNewer = { ...dependencies, clientToken: async () => newer };
  assert.equal(await linkNativeInput(input, linkFromNewer), null);
  window.expiresAt = Date.now() - 1;
  const stranger = await linkNativeInput(input, linkFromNewer);
  assert.deepEqual(
    { retry: stranger.retry, workId: stranger.workId },
    { retry: false, workId: messageId },
  );
  assert.equal(store.get(`work-client:${messageId}`).clientId, window.clientId);
});

test("linkage partial success offers a link-only retry with the same accepted message identity", async () => {
  const input = {
    id: "cc98707b-c13f-4dbd-8491-a953d04bddcd",
    environmentId: "native",
    threadId: "existing",
  };
  const calls = [];
  let unavailable = true;
  const dependencies = {
    clientToken: async () => "window",
    post: async (path, body) => {
      calls.push({ path, body });
      if (unavailable) throw Error("Work area disconnected");
    },
  };
  const failure = await linkNativeInput(input, dependencies);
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
  const pin = JSON.parse(
    await readFile(new URL("../vendor/tot-chat/SOURCE.json", import.meta.url), "utf8"),
  );
  const archive = new URL(`../vendor/tot-chat/${pin.archive}`, import.meta.url);
  const source = execFileSync(
    "tar",
    ["-xOf", archive.pathname, "packages/client-runtime/src/state/composerDispatch.ts"],
    { encoding: "utf8" },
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
