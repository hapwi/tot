import test from "node:test";
import assert from "node:assert/strict";
import { createServer, get } from "node:http";
import { once } from "node:events";
import { gunzipSync } from "node:zlib";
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
  assert.equal(compact.coordinator.session, source.coordinator.session);
  assert.equal(compact.coordinator.composerCatalog, source.coordinator.composerCatalog);
  assert.equal(compact.coordinator.catalog, null);
  assert.equal(compact.coordinator.handoff, null);
  assert.equal(source.work.length, 2);
  assert.ok(source.coordinator.handoff.audit);
  const delta = nativeStateView({ rev: 9, work: { upsert: [assignment, chat], remove: ["old"] } });
  assert.deepEqual(delta.work, { upsert: [assignment], remove: ["old", "greeting"] });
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
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const read = (encoding: string) =>
    new Promise((resolve, reject) => {
      const request = get(
        {
          host: "127.0.0.1",
          port: server.address().port,
          path: "/",
          agent: false,
          headers: { "accept-encoding": encoding },
        },
        (response) => {
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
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
    });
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

test("native startup reads only saved preferences and session identity before worker history is loaded", () => {
  const reads = [];
  const settings = {
    "chat-selection": {
      providerId: "configured",
      modelId: "saved",
      options: { reasoning: "high" },
    },
    preferences: { hapstack: true, nickname: "Tot" },
  };
  const store = {
    get(key: string | number) {
      reads.push(key);
      return settings[key] ?? null;
    },
    all() {
      assert.fail("startup must not read history or assignments");
    },
  };
  const projector = new StateProjector({
    store,
    pairing: { instanceId: "tot" },
    serviceVersion: "0.4.0",
    serviceIdentity: { sourceCommit: "fixture" },
    t3: {
      connection: () => ({
        endpoint: "http://worker",
        environmentId: "regular-t3",
        scope: ["read"],
        credential: "never expose",
      }),
    },
  });
  const shell = projector.nativeBootstrap({
    id: "persistent",
    epoch: "same",
    environmentId: "tot-t3",
    threadId: "main",
    state: "idle",
    activeRunId: null,
    token: "never expose",
  });
  assert.equal(shell.harnessPending, true);
  assert.equal(shell.coordinator.session.threadId, "main");
  assert.equal(shell.coordinator.session.epoch, "same");
  assert.equal(shell.coordinator.selection.options.reasoning, "high");
  assert.equal(shell.preferences.hapstack, true);
  assert.equal(shell.connection.environmentId, "regular-t3");
  assert.equal(shell.discovery, null);
  assert.ok(
    reads.every((key) => ["chat-selection", "preferences", "chat-connection-error"].includes(key)),
  );
  assert.ok(!JSON.stringify(shell).includes("never expose"));
});
