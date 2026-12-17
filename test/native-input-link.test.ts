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
import { NativeMcp } from "../src/chat/native-mcp.ts";
import {
  nativeDispatchReference,
  nativeInputReference,
  linkNativeInput,
  nativeFollowUpDefault,
} from "./fixtures/legacy-client-input-link.ts";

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
  return { store, session, client, workArea, chat };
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

test("the iPhone's plain socket send binds its own device to the host browser before or after intake", (t) => {
  const { store, session, client, workArea } = fixture(t);
  type Access = Parameters<NativeWebClient["associateInput"]>[2];
  const phone = { device: { deviceId: "phone" } } as Access;
  const mac = { device: { deviceId: "mac" } } as Access;
  // The exact link body ConversationSocket.link posts beside its dispatch frame: no token, no browser.
  const link = (id: string) => ({
    id,
    environmentId: session.environmentId,
    threadId: session.threadId,
    clientBrowser: "none",
  });
  const early = "0d4b0a59-7d0b-4c19-9a43-1a4f0a4f8e11";
  assert.deepEqual(client.associateInput({ headers: {} }, link(early), phone, workArea), {
    associated: true,
  });
  const binding = store.get(`work-client:${early}`);
  assert.equal(binding?.clientId, "browserless:phone");
  assert.equal(binding?.nativePreview, false);
  assert.equal(binding?.browserClientId, undefined);
  assert.equal(store.all("work", "id=?", early).length, 0, "the link never submits the message");
  assert.deepEqual(client.associateInput({ headers: {} }, link(early), phone, workArea), {
    associated: true,
  });
  assert.deepEqual(client.associateInput({ headers: {} }, link(early), mac, workArea), {
    associated: false,
  });
  assert.deepEqual(store.get(`work-client:${early}`), binding, "the first owner is kept");

  // A link that lands just after intake (the steer arrived first) still binds; a stale one does not.
  const intake = (id: string, observedAt: number) => {
    store.put("work", {
      id,
      project_id: "project",
      coordinator_id: "tot",
      request: "Steer",
      prompt: "",
      status: "running",
      created_at: "2026-11-19",
      updated_at: "2026-11-19",
    });
    store.set(`provider-input:${id}`, {
      id,
      workId: id,
      phase: "accepted",
      kind: "user",
      createdAt: "2026-11-19",
      nativeClient: true,
      sessionId: session.id,
      observedAt: new Date(observedAt).toISOString(),
    } satisfies InputReceipt);
  };
  const late = "6a1f2c1e-2b4f-4a8e-b0f3-1c0f6d6c2a77";
  intake(late, Date.now() - 2000);
  assert.deepEqual(client.associateInput({ headers: {} }, link(late), phone, workArea), {
    associated: true,
  });
  assert.equal(store.get(`work-client:${late}`)?.clientId, "browserless:phone");
  const stale = "9e3f5b1a-4c2d-4e6f-8a1b-2c3d4e5f6a7b";
  intake(stale, Date.now() - 10 * 60_000);
  assert.deepEqual(client.associateInput({ headers: {} }, link(stale), phone, workArea), {
    associated: false,
    workId: stale,
  });
  assert.equal(store.get(`work-client:${stale}`) ?? undefined, undefined);
  // Without the browserless declaration a token is still required.
  const { clientBrowser: _none, ...tokenless } = link("2f0c1d9e-8b7a-4c6d-9e5f-0a1b2c3d4e5f");
  assert.throws(
    () => client.associateInput({ headers: {} }, tokenless, phone, workArea),
    /disconnected/,
  );
});

test("the first browser call of an iPhone request waits for its late device link and uses only the host browser", async (t) => {
  const { store, session, client, workArea, chat } = fixture(t);
  let turnLive = true;
  t.mock.method(chat, "requireSession", () => session);
  t.mock.method(chat, "source", () => ({
    assertCurrent: () => {
      if (!turnLive) throw new Error("The request was canceled.");
    },
    verify: async () => {},
  }));
  const native = new NativeMcp(chat);
  t.mock.method(native, "client", () => ({
    rpc: async (method: string) =>
      method === "tools/list"
        ? { tools: [{ name: "preview_status" }, { name: "preview_open" }] }
        : { content: [] },
  }));
  const selections: boolean[] = [];
  const used: (string | null)[] = [];
  const route = async (clientId: string | null) => {
    used.push(clientId);
    return { content: [] };
  };
  native.browsers = {
    backgroundClientId: (hostOnly: boolean) => {
      selections.push(hostOnly);
      return hostOnly ? "host-browser" : "other-mac";
    },
    call: (clientId: string) => route(clientId),
    callHost: () => route(null),
    manage: (clientId: string | null) => route(clientId),
  } as never;
  const phone = { device: { deviceId: "phone" } } as Parameters<
    NativeWebClient["associateInput"]
  >[2];
  // Intake observed the socket send; its authenticated link has not landed yet.
  const intake = (id: string, observedAt = Date.now()) => {
    store.put("work", {
      id,
      project_id: "project",
      coordinator_id: "tot",
      request: "Open the site",
      prompt: "",
      status: "running",
      created_at: "2026-11-19",
      updated_at: "2026-11-19",
    });
    store.set(`provider-input:${id}`, {
      id,
      workId: id,
      phase: "accepted",
      kind: "user",
      createdAt: "2026-11-19",
      nativeClient: true,
      sessionId: session.id,
      observedAt: new Date(observedAt).toISOString(),
    } satisfies InputReceipt);
  };
  const link = (id: string, extra: Record<string, unknown> = { clientBrowser: "none" }) => ({
    id,
    environmentId: session.environmentId,
    threadId: session.threadId,
    ...extra,
  });
  const firstCall = (id: string) =>
    native.call(
      { workId: id, coordinatorRunId: "run" },
      { nativeAuthorizationHeader: "private" },
      "tot_browser_status",
      {},
    );
  const tick = () => new Promise((resolve) => setTimeout(resolve, 80));

  const late = "3b7c9d2e-1f4a-4b6c-8d0e-2a4b6c8d0e1f";
  intake(late);
  let settled = false;
  const pending = firstCall(late).finally(() => {
    settled = true;
  });
  await tick();
  assert.equal(settled, false, "dispatch won the race: the call waits instead of refusing");
  assert.deepEqual(client.associateInput({ headers: {} }, link(late), phone, workArea), {
    associated: true,
  });
  await pending;
  assert.deepEqual(selections, [true], "the phone's request selects only the host's browser");
  assert.deepEqual(used, ["host-browser"]);
  await firstCall(late);
  assert.deepEqual(selections, [true], "selected once");

  // Terminal outcomes end the wait at once with the accurate refusal, never another device.
  const unresolved = /browser is unresolved/;
  const stopped = "5d9e1f3a-2b4c-4d6e-8f0a-1b3c5d7e9f2a";
  intake(stopped);
  const stopping = firstCall(stopped);
  await tick();
  store.set(`stop:${stopped}`, { requestedAt: "2026-11-19" });
  await assert.rejects(stopping, (error: Error) => {
    assert.match(error.message, unresolved);
    assert.match(error.message, /Keep only the browser step pending/);
    assert.match(error.message, /public URL can still use native fetch or a direct GET with tot_terminal/);
    return true;
  });
  const canceled = "7f1a3b5c-4d6e-4f8a-9b0c-3d5e7f9a1b4c";
  intake(canceled);
  const canceling = firstCall(canceled);
  await tick();
  turnLive = false;
  await assert.rejects(canceling, /request was canceled/);
  turnLive = true;
  // A window opened after intake is definitively refused as this input's source.
  const refused = "9a3c5e7f-6b8d-4a0c-8e2f-5b7d9f1a3c6e";
  intake(refused, Date.now() - 1000);
  const refusing = firstCall(refused);
  await tick();
  const window = workArea.register({ visible: true }, {});
  assert.deepEqual(
    client.associateInput(
      { headers: {} },
      link(refused, { clientToken: window.clientToken }),
      { device: null },
      workArea,
    ),
    { associated: false, workId: refused },
  );
  await assert.rejects(refusing, unresolved);
  assert.deepEqual(used, ["host-browser", "host-browser"], "no refused request used a browser");
});
