import test from "node:test";
import assert from "node:assert/strict";
import { createServer, get, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";
import { gunzipSync } from "node:zlib";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";
import { Coordinators } from "../src/chat/coordinators.ts";
import { Connections } from "../src/connections.ts";
import { PendingInputConnections } from "../src/pending-input.ts";
import { Pairing } from "../src/pairing.ts";
import { Engine } from "../src/engine.ts";
import { HapstackUpdates } from "../src/hapstack-updates.ts";
import { WorkerStream } from "../src/provider/worker-stream.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { sendResponse } from "../src/http-response.ts";
import { StateProjector, nativeStateView } from "../src/state-feed.ts";

test("native shell state keeps assignments, pending input and card anchors without downloading the native chat/setup feed twice", () => {
  const assignment = {
    id: "owner",
    kind: "assignment",
    workers: [{ threadId: "worker", runId: "run" }],
    goal: { version: 3 },
    outcome: { evidence: "verified" },
  };
  const chat = {
    id: "greeting",
    kind: "chat",
    threadActivity: Array(100).fill({ text: "historical chat activity" }),
  };
  const source = {
    rev: 8,
    work: [chat, assignment],
    messages: [{ id: "reply", work_id: "owner" }],
    pendingInputs: [{ requestId: "question" }],
    preferences: { hapstack: true },
    coordinator: {
      backend: "tot-t3",
      session: { threadId: "main" },
      composerCatalog: { providers: ["configured"] },
      catalog: { setup: "large provider configuration" },
      handoff: { audit: "retained durable setup evidence" },
    },
  };
  const compact = nativeStateView(source);
  assert.deepEqual(compact.work, [assignment]);
  assert.equal(compact.messages, source.messages);
  assert.equal(compact.pendingInputs, source.pendingInputs);
  assert.equal(compact.preferences, source.preferences);
  assert.ok(compact.coordinator);
  assert.equal(compact.coordinator.session, source.coordinator.session);
  assert.equal(compact.coordinator.composerCatalog, source.coordinator.composerCatalog);
  assert.equal(compact.coordinator.catalog, null);
  assert.equal(compact.coordinator.handoff, null);
  assert.equal(source.work.length, 2);
  assert.ok(source.coordinator.handoff.audit);
  const delta = nativeStateView({ rev: 9, work: { upsert: [assignment, chat], remove: ["old"] } });
  assert.deepEqual(delta.work, { upsert: [assignment], remove: ["old", "greeting"] });
});

test("native shell omits duplicate activity in snapshots and deltas while keeping held work and detail intact", () => {
  const assignment = {
    id: "held",
    kind: "assignment",
    threadActivity: [{ itemId: "retained", text: "history" }],
    activity: [{ text: "recent" }],
    goal: { state: "paused" },
    workers: [{ threadId: "worker" }],
  };
  const snapshot = nativeStateView({
    work: [assignment],
    pendingInputs: [{ requestId: "permission" }],
  });
  assert.deepEqual(snapshot.work, [{ ...assignment, threadActivity: [] }]);
  assert.equal(snapshot.work[0].goal, assignment.goal);
  assert.equal(snapshot.work[0].workers, assignment.workers);
  assert.deepEqual(snapshot.pendingInputs, [{ requestId: "permission" }]);
  const delta = nativeStateView({ work: { upsert: [assignment], remove: ["deleted"] } });
  assert.deepEqual(delta.work, {
    upsert: [{ ...assignment, threadActivity: [] }],
    remove: ["deleted"],
  });
  assert.equal(assignment.threadActivity[0].itemId, "retained");
});

test("large JSON and client assets use negotiated gzip while status, security headers and identity clients remain intact", async (t) => {
  const body = JSON.stringify({
    work: Array(1000).fill({ message: "retained assignment and worker evidence" }),
  });
  const server = createServer((req, res) => {
    res.setHeader("vary", "Origin");
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-tot-instance", "fixture");
    void sendResponse(
      req,
      res,
      200,
      body,
      req.url === "/asset" ? "text/javascript" : "application/json",
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const read = (encoding: string) =>
    new Promise<{ headers: IncomingHttpHeaders; status: number | undefined; bytes: Buffer }>(
      (resolve, reject) => {
        const request = get(
          {
            host: "127.0.0.1",
            port: address.port,
            path: "/",
            agent: false,
            headers: { "accept-encoding": encoding },
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("end", () =>
              resolve({
                headers: response.headers,
                status: response.statusCode,
                bytes: Buffer.concat(chunks),
              }),
            );
          },
        );
        request.on("error", reject);
      },
    );
  const compressed = await read("gzip, deflate, br");
  assert.equal(compressed.status, 200);
  assert.equal(compressed.headers["content-encoding"], "gzip");
  assert.equal(gunzipSync(compressed.bytes).toString(), body);
  assert.ok(compressed.bytes.length < Buffer.byteLength(body) / 10);
  assert.equal(compressed.headers["cache-control"], "no-store");
  assert.equal(compressed.headers["x-tot-instance"], "fixture");
  assert.equal(compressed.headers.vary, "Origin, Accept-Encoding");
  const identity = await read("gzip;q=0, *;q=1");
  assert.equal(identity.headers["content-encoding"], undefined);
  assert.equal(identity.bytes.toString(), body);
});

test("native startup reads only saved preferences and session identity before worker history is loaded", (t) => {
  const { store, worker, coordinator: chat, directory } = coordinatorFixture(t, T3ChatCoordinator);
  const native = new ProviderCoordinator(
    store,
    worker,
    directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  t.after(() => native.close());
  const connections = new Connections(store);
  const pairing = new Pairing(store, {
    endpoint: "http://127.0.0.1:4317",
    localOrigins: new Set(),
  });
  store.set("chat-selection", {
    providerId: "configured",
    providerTitle: "Configured",
    modelId: "saved",
    modelTitle: "Saved",
    options: { reasoning: "high" },
  });
  store.set("preferences", { hapstack: true, nickname: "Tot" });
  store.set("connection", {
    endpoint: "http://worker",
    environmentId: "regular-t3",
    scope: "read",
    token: "never expose",
    credentialId: "fixture",
    expiresAt: Date.now() + 60000,
  });
  const projector = new StateProjector({
    store,
    t3: worker,
    engine: new Engine(store, worker),
    pendingInputs: new PendingInputConnections(store, connections, () => {}),
    pairing,
    hapstack: new HapstackUpdates(store, directory),
    serviceVersion: "0.4.0",
    serviceIdentity: { sourceCommit: "fixture", sourceDirty: false, sourceDigest: "fixture" },
    dataDir: directory,
    provider: new Coordinators(store, native, chat),
    workerStream: new WorkerStream(store, worker, chat, () => {}),
    local: [],
    t3PublicEndpoint: null,
    agents: () => ({
      agents: [],
      paused: [],
      unverified: [],
      errors: [],
      checkedAt: "",
      projectActivity: { environmentId: null, latestByProject: {} },
    }),
  });
  const reads: string[] = [];
  const get = store.get.bind(store);
  t.mock.method(store, "get", (key: string, fallback: unknown = null) => {
    reads.push(key);
    return get(key, fallback);
  });
  t.mock.method(store, "all", () => assert.fail("startup must not read history or assignments"));
  const session: ChatProviderSession & { token: string } = {
    id: "persistent",
    backend: "tot-t3",
    epoch: "same",
    environmentId: "tot-t3",
    threadId: "main",
    projectId: "project",
    state: "idle",
    activeRunId: null,
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: {
      providerId: "configured",
      providerTitle: "Configured",
      modelId: "saved",
      modelTitle: "Saved",
    },
    token: "never expose",
  };
  store.set("chat-prompt-suggestion", { threadId: "main", text: "Next question" });
  const shell = projector.nativeBootstrap(session);
  assert.equal(shell.coordinator.promptSuggestion?.threadId, "main");
  assert.equal(reads.filter(key => key === "chat-prompt-suggestion").length, 1);
  assert.equal(shell.harnessPending, true);
  assert.equal(shell.coordinator.session.threadId, "main");
  assert.equal(shell.coordinator.session.epoch, "same");
  assert.ok(shell.coordinator.selection);
  assert.equal(shell.coordinator.selection.options?.reasoning, "high");
  assert.equal(shell.preferences.hapstack, true);
  assert.ok(shell.connection);
  assert.equal(shell.connection.environmentId, "regular-t3");
  assert.equal(shell.discovery, null);
  assert.ok(
    reads.every((key) =>
      ["connection", "chat-selection", "preferences", "ui-theme", "chat-connection-error", "chat-prompt-suggestion"].includes(key),
    ),
  );
  assert.ok(!JSON.stringify(shell).includes("never expose"));
});
