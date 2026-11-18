import { isRecord } from "../src/shared/json.ts";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import type { DiscoveryRecord } from "../src/shared/settings.ts";
import type { Model } from "../web/src/lib/api.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { Engine, WORKSPACE_ID } from "../src/engine.ts";
import { T3, validateEndpoint } from "../src/t3.ts";
import { modelOptions } from "../src/model-options.ts";
import { agents, workerReferences } from "../src/agents.ts";
import { readMemory } from "../src/memory.ts";
import { uploadPhoto, pendingPhotos, discardPhoto } from "../src/photos.ts";

const selection = { scope: "workspace", providerId: "provider", modelId: "real-model" };
const discovery: DiscoveryRecord = {
  providers: [
    {
      providerInstanceId: "provider",
      driverKind: "codex",
      canRunChildTask: true,
      models: [{ id: "real-model" }],
    },
  ],
  projects: [
    { id: "p1", title: "Project one", workspaceRoot: "/projects/one" },
    { id: "p2", title: "Project two", workspaceRoot: "/projects/two" },
  ],
};
function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-test-"));
  let store = new Store(dir);
  store.set("selection", selection);
  store.set("discovery", discovery);
  store.set("connection", {
    endpoint: "http://127.0.0.1:3773",
    token: "fixture-token",
    expiresAt: Date.now() + 60000,
    credentialId: "credential-one",
    environmentId: "env-test",
  });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    get store() {
      return store;
    },
    reopen() {
      store.close();
      store = new Store(dir);
      return store;
    },
  };
}
async function settled(engine: Engine, id: string) {
  for (let i = 0; i < 200; i++) {
    if (!engine.watching.has(id)) return;
    await new Promise((r) => setTimeout(r, 2));
  }
  throw new Error("Engine did not settle");
}
type Call = { name: T3ToolName; args: Record<string, unknown> };
type TestMethods = {
  connection?: () => unknown;
  discover?: () => unknown;
  call?: (name: T3ToolName, args: Record<string, unknown>) => unknown;
  fetch?: typeof fetch;
};
function testClient(t: test.TestContext, store: Store, methods: TestMethods) {
  const client = new T3(store, methods.fetch ? { fetchImpl: methods.fetch } : {});
  if (methods.connection) t.mock.method(client, "connection", methods.connection);
  if (methods.discover) t.mock.method(client, "discover", methods.discover);
  if (methods.call) t.mock.method(client, "call", methods.call);
  return client;
}
function fakeT3(
  t: test.TestContext,
  store: Store,
  overrides: Partial<Record<T3ToolName, (args: Record<string, unknown>) => unknown>> = {},
) {
  const calls: Call[] = [];
  let sent = false;
  let prompt = "";
  const client = testClient(t, store, {
    discover: async () => discovery,
    async call(name, args) {
      calls.push({ name, args });
      const override = overrides[name];
      if (override) return override(args);
      if (name === "t3_thread_launch")
        return { threadId: "thread-one", projectId: "scratch-project" };
      if (name === "t3_thread_send") {
        sent = true;
        assert.ok(typeof args.message === "string");
        assert.ok(typeof args.message === "string");
        prompt = args.message;
        return { runId: "run-one", messageId: "message-one", status: "running" };
      }
      if (name === "t3_thread_wait") return { status: "completed", timedOut: false };
      if (name === "t3_thread_read")
        return {
          thread: { projectId: "scratch-project", status: sent ? "completed" : "idle" },
          recentRuns: sent ? [{ runId: "run-one", status: "completed" }] : [],
          hasMore: false,
          nextPosition: null,
          items: sent
            ? [
                { itemId: "user-one", runId: "run-one", createdBy: "user", text: prompt },
                {
                  itemId: "answer",
                  runId: "run-one",
                  createdBy: "agent",
                  type: "assistant_message",
                  text: "README inspected. <tot-memory>Use the existing project tools.</tot-memory>",
                  status: "completed",
                },
              ]
            : [],
        };
      throw new Error(`Unexpected call ${name}`);
    },
  });
  return Object.assign(client, { calls });
}

test("catalog options reject invented values and preserve unknown defaults", () => {
  const model: Pick<Model, "options"> = {
    options: [
      {
        id: "reasoningEffort",
        label: "Reasoning",
        type: "select",
        currentValue: "low",
        options: [
          { id: "low", label: "low", isDefault: true },
          { id: "high", label: "high" },
        ],
      },
      {
        id: "serviceTier",
        label: "Speed",
        type: "select",
        currentValue: "default",
        options: [
          { id: "default", label: "default" },
          { id: "priority", label: "priority" },
        ],
      },
      { id: "fastMode", label: "Fast", type: "boolean" },
    ],
  };
  assert.deepEqual(modelOptions(model), {
    fastMode: false,
    reasoningEffort: "high",
    serviceTier: "default",
  });
  assert.deepEqual(modelOptions(model, { reasoningEffort: "high", fastMode: false }), {
    fastMode: false,
    reasoningEffort: "high",
    serviceTier: "default",
  });
  assert.throws(() => modelOptions(model, { reasoningEffort: "invented" }), /advertised/);
  assert.throws(() => modelOptions(model, { unrelated: true }), /does not advertise/);
});

test("complete history retrieves the first message and older facts without crossing project scope", (t) => {
  const f = fixture(t);
  for (let i = 0; i < 35; i++)
    f.store.put("messages", {
      id: `memory-${i}`,
      project_id: WORKSPACE_ID,
      role: "user",
      text: i === 0 ? "hi" : `Earlier fact ${i}`,
      created_at: new Date(1700000000000 + i * 1000).toISOString(),
    });
  f.store.put("messages", {
    id: "p1-fact",
    project_id: "p1",
    role: "user",
    text: "Project one private fact",
    created_at: "2020-01-01T00:00:00Z",
  });
  f.store.put("messages", {
    id: "hidden-fact",
    project_id: "unauthorized",
    role: "user",
    text: "Excluded fact",
    created_at: "2010-01-01T00:00:00Z",
  });
  f.store.put("knowledge", {
    project_id: WORKSPACE_ID,
    text: "Use Next.js, vp commands and Bun as package manager.",
    updated_at: "2026-10-17T00:00:00Z",
  });
  f.store.put("knowledge", {
    project_id: "p1",
    text: "Cursor Origin is authoritative; GitHub is a mirror.",
    updated_at: "2026-10-17T00:00:00Z",
  });
  const page = readMemory(f.store, { limit: 10 });
  assert.equal(page.firstUserMessage!.id, "p1-fact");
  assert.equal(page.totalMessages, 36);
  assert.equal(readMemory(f.store, { query: "hi" }).results[0].text, "hi");
  assert.equal(
    readMemory(f.store, { before: page.nextCursor ?? undefined, limit: 50 }).results.length,
    26,
  );
  assert.equal(readMemory(f.store, { projectId: "p2", query: "private" }).results.length, 0);
  assert.match(String(readMemory(f.store, { query: "Next.js vp Bun" }).storedNotes[0].text), /Bun/);
  assert.equal(
    readMemory(f.store, { projectId: "p2", query: "Cursor Origin" }).storedNotes.length,
    0,
  );
  assert.match(
    String(readMemory(f.store, { projectId: "p1", query: "Cursor Origin" }).storedNotes[0].source),
    /not a fresh live check/,
  );
  assert.throws(() => readMemory(f.store, { projectId: "unauthorized" }), /authorized/);
});

test("parent completion waits for project workers and follows up once without relaunching", async (t) => {
  const f = fixture(t);
  let workerRunning = true;
  let latest = "parent-run";
  const calls: Call[] = [];
  const t3 = testClient(t, f.store, {
    discover: async () => discovery,
    connection: () => f.store.get("connection"),
    async call(name: T3ToolName, args: Record<string, unknown>) {
      calls.push({ name, args });
      if (name === "t3_thread_launch") return { threadId: "parent", projectId: "scratch-project" };
      if (name === "t3_thread_send") {
        latest = "followup-run";
        return { runId: latest, messageId: "followup-message", status: "running" };
      }
      if (name === "t3_thread_read" && args.threadId === "worker")
        return {
          thread: {
            threadId: "worker",
            projectId: "p1",
            latestRunId: "worker-run",
            activeRunId: workerRunning ? "worker-run" : null,
            title: "Actual project execution",
            status: workerRunning ? "running" : "completed",
            providerInstanceId: "provider",
            model: "real-model",
          },
          recentRuns: [{ runId: "worker-run", status: workerRunning ? "running" : "completed" }],
          items: [],
          hasMore: false,
        };
      if (name === "t3_thread_read")
        return {
          thread: { projectId: "scratch-project", latestRunId: latest, status: "completed" },
          recentRuns: [{ runId: latest, status: "completed" }],
          hasMore: false,
          items:
            latest === "parent-run"
              ? [
                  {
                    type: "dynamic_tool",
                    runId: latest,
                    text: JSON.stringify({
                      toolName: "mcp__t3_code__t3_thread_launch",
                      output: { threadId: "worker", runId: "worker-run" },
                    }),
                  },
                ]
              : [
                  {
                    itemId: "result",
                    type: "assistant_message",
                    createdBy: "agent",
                    runId: latest,
                    text: "Worker result inspected.",
                  },
                ],
        };
      throw new Error(`Unexpected call ${name}`);
    },
  });
  const engine = new Engine(f.store, t3);
  engine.stopped = true;
  const id = "worker-followup-0001";
  await engine.submit("Implement in Project one.", id);
  const thread = await engine.ensureThread(engine.work(id));
  engine.update(id, { thread_id: thread, run_id: "parent-run", status: "running" });
  assert.equal(await engine.readWork(engine.work(id)), "waiting_for_workers");
  assert.equal(engine.work(id).result, null);
  workerRunning = false;
  seedTaskEvidence(f.store, id, f.store.get(`workers:${id}`)![0]);
  await engine.readWork(engine.work(id));
  assert.equal(await engine.readWork(engine.work(id)), "completed");
  assert.equal(engine.work(id).result, "Worker result inspected.");
  assert.equal(calls.filter((call) => call.name === "t3_thread_launch").length, 1);
  assert.equal(calls.filter((call) => call.name === "t3_thread_send").length, 1);
  assert.match(
    String(calls.find((call) => call.name === "t3_thread_send")!.args.clientRequestId),
    /^tot-workers-/,
  );
});

test("idle coordinator stays open and reopens only the recorded archived thread", async (t) => {
  const f = fixture(t);
  const organization: unknown[] = [];
  const t3 = fakeT3(t, f.store, {
    t3_thread_organize(args) {
      organization.push(args.action);
      return {};
    },
  });
  const engine = new Engine(f.store, t3);
  await engine.submit("First.", "archive-request-0001");
  await settled(engine, "archive-request-0001");
  assert.deepEqual(organization, []);
  f.store.set("coordinator-archived:thread-one", true);
  await engine.submit("Second.", "archive-request-0002");
  await settled(engine, "archive-request-0002");
  assert.deepEqual(organization, ["unarchive"]);
  assert.equal(t3.calls.filter((call) => call.name === "t3_thread_launch").length, 1);
});

test("photo upload uses T3 signed transport and rejects unsupported image data", async (t) => {
  const f = fixture(t);
  const sent: {
    name?: T3ToolName;
    args?: Record<string, unknown>;
    url?: string;
    bytes?: number;
  }[] = [];
  const t3 = testClient(t, f.store, {
    connection: () => ({ endpoint: "http://127.0.0.1:3773", credentialId: "credential-one" }),
    call: async (name, args) => {
      sent.push({ name, args });
      return { attachmentId: "t3-pending-photo", relativeUrl: "/signed-upload?signature=test" };
    },
    fetch: async (url, args) => {
      assert.ok(args && Buffer.isBuffer(args.body));
      sent.push({ url: String(url), bytes: args.body.length });
      return new Response(null, { status: 200 });
    },
  });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jK1cAAAAASUVORK5CYII=",
    "base64",
  );
  const photo = await uploadPhoto(t3, f.store, tmpdir(), "image/png", "photo.png", png);
  const photoPath = f.store.get(`photo:${photo.id}`)!.path;
  t.after(() => rmSync(join(tmpdir(), "photos", photoPath), { force: true }));
  assert.equal(sent[0].name, "t3_attachment_prepare_upload");
  assert.match(String(sent[1].url), /^http:\/\/127\.0\.0\.1:3773\/signed-upload/);
  assert.equal(sent[1].bytes, png.length);
  assert.equal(f.store.get(`photo:${photo.id}`)!.attachmentId, "t3-pending-photo");
  await assert.rejects(
    uploadPhoto(t3, f.store, tmpdir(), "image/png", "bad.png", Buffer.from("not an image")),
    /do not match/,
  );
  const large = Buffer.alloc(9 * 1024 * 1024);
  png.copy(large);
  const largePhoto = await uploadPhoto(t3, f.store, tmpdir(), "image/png", "large.png", large);
  const largePath = f.store.get(`photo:${largePhoto.id}`)!.path;
  t.after(() => rmSync(join(tmpdir(), "photos", largePath), { force: true }));
  assert.equal(
    sent.at(-1)!.bytes,
    large.length,
    "signed upload has exact raw bytes, no multipart or base64 overhead",
  );
  await assert.rejects(
    uploadPhoto(
      t3,
      f.store,
      tmpdir(),
      "image/png",
      "too-large.png",
      Buffer.alloc(10 * 1024 * 1024 + 1),
    ),
    /10 MiB/,
  );
});

test("photo send keeps its real T3 attachment identity and never retries an uncertain send", async (t) => {
  const f = fixture(t);
  const calls: Call[] = [];
  f.store.set("photo:photo-one", {
    id: "photo-one",
    attachmentId: "signed-t3-attachment",
    name: "Screenshot.png",
    mimeType: "image/png",
    sizeBytes: 68,
    uploadedAt: Date.now(),
    credentialId: "credential-one",
  });
  const engine = new Engine(
    f.store,
    testClient(t, f.store, {
      discover: async () => discovery,
      connection: () => f.store.get("connection"),
      async call(name: T3ToolName, args) {
        calls.push({ name, args });
        if (name === "t3_thread_send_attachments") throw new Error("Connection lost after send");
        if (name === "t3_thread_read") return { items: [], hasMore: false, nextPosition: null };
        throw new Error(`Unexpected ${name}`);
      },
    }),
  );
  engine.watch = () => {};
  const id = "photo-delivery-0001";
  await engine.submit("Here is the screenshot.", id, ["photo-one"]);
  engine.update(id, { thread_id: "existing-thread" });
  await assert.rejects(engine.reconcileSend(engine.work(id)), /Connection lost/);
  assert.deepEqual(calls[0].args.attachments, [
    {
      id: "signed-t3-attachment",
      type: "image",
      name: "Screenshot.png",
      mimeType: "image/png",
      sizeBytes: 68,
    },
  ]);
  await assert.rejects(engine.reconcileSend(engine.work(id)), /No automatic resend/);
  assert.equal(calls.filter((call) => call.name === "t3_thread_send_attachments").length, 1);
  assert.deepEqual(f.store.get(`message-photos:${id}`), ["photo-one"]);
});

test("attachment counts, total size and discard follow T3 pending-upload ownership", async (t) => {
  const f = fixture(t);
  const calls: Call[] = [];
  const photoDir = mkdtempSync(join(tmpdir(), "tot-discard-"));
  t.after(() => rmSync(photoDir, { recursive: true, force: true }));
  const t3 = testClient(t, f.store, {
    connection: () => f.store.get("connection"),
    async call(name, args) {
      calls.push({ name, args });
    },
  });
  const ids = Array.from({ length: 9 }, (_, i) => `image-${i}`);
  for (const id of ids)
    f.store.set(`photo:${id}`, {
      id,
      path: join(photoDir, id),
      attachmentId: `pending-${id}`,
      sizeBytes: 1024 * 1024,
      credentialId: "credential-one",
      uploadedAt: Date.now(),
    });
  assert.equal(pendingPhotos(f.store, ids, t3).length, 9, "no Tot-only eight-image limit");
  f.store.set("photo:image-0", { ...f.store.get("photo:image-0"), sizeBytes: 80 * 1024 * 1024 });
  assert.throws(() => pendingPhotos(f.store, ids, t3), /80 MiB/);
  assert.throws(
    () =>
      pendingPhotos(
        f.store,
        Array.from({ length: 101 }, (_, i) => `id-${i}`),
        t3,
      ),
    /100 images/,
  );
  await discardPhoto(t3, f.store, "image-1");
  assert.equal(calls[0].name, "t3_attachment_discard");
  assert.equal(calls[0].args.attachmentId, "pending-image-1");
  assert.equal(f.store.get("photo:image-1"), null);
  f.store.set("photo:image-2", { ...f.store.get("photo:image-2"), claimed: "saved-work" });
  await assert.rejects(discardPhoto(t3, f.store, "image-2"), /unsent/);
  assert.ok(f.store.get("photo:image-2"));
});

test("prepared photo and caption become one persisted attached T3 message", async (t) => {
  const f = fixture(t);
  const delivery: { sent: { message: string; attachments: Record<string, unknown>[] } | null } = {
    sent: null,
  };
  f.store.set("photo:prepared-image", {
    id: "prepared-image",
    attachmentId: "t3-uploaded-image",
    name: "iPhone Screenshot.png",
    mimeType: "image/png",
    sizeBytes: 6132000,
    uploadedAt: Date.now(),
    credentialId: "credential-one",
  });
  const t3 = fakeT3(t, f.store, {
    t3_thread_send_attachments: async (args) => {
      assert.ok(
        typeof args.message === "string" &&
          Array.isArray(args.attachments) &&
          args.attachments.every(isRecord),
      );
      delivery.sent = { message: args.message, attachments: args.attachments };
      return { runId: "image-run", messageId: "image-message", status: "running" };
    },
    t3_thread_read: async () => ({
      thread: { projectId: "scratch-project", status: delivery.sent ? "completed" : "idle" },
      recentRuns: delivery.sent ? [{ runId: "image-run", status: "completed" }] : [],
      hasMore: false,
      nextPosition: null,
      items: delivery.sent
        ? [
            {
              itemId: "image-message",
              runId: "image-run",
              createdBy: "user",
              text: delivery.sent.message,
            },
            {
              itemId: "result",
              runId: "image-run",
              type: "assistant_message",
              createdBy: "agent",
              text: "Screenshot received.",
              status: "completed",
            },
          ]
        : [],
    }),
  });
  const engine = new Engine(f.store, t3);
  const id = "photo-success-0001";
  await engine.submit("Keep my caption: screenshot context", id, ["prepared-image"]);
  await settled(engine, id);
  assert.equal(engine.work(id).status, "completed");
  assert.equal(engine.work(id).message_id, "image-message");
  assert.ok(delivery.sent);
  assert.equal(delivery.sent.attachments[0].id, "t3-uploaded-image");
  assert.match(String(delivery.sent.message), /Keep my caption: screenshot context/);
  assert.deepEqual(f.store.get(`message-photos:${id}`), ["prepared-image"]);
  assert.equal(f.store.all("messages", "id=?", id)[0].text, "Keep my caption: screenshot context");
  await engine.submit("Keep my caption: screenshot context", id, ["prepared-image"]);
  assert.equal(t3.calls.filter((call) => call.name === "t3_thread_send_attachments").length, 1);
});

test("follow-ups reuse context after restart and launch with explicit options and authorized access", async (t) => {
  const f = fixture(t);
  const d = structuredClone(discovery);
  d.runtimeMode = "full-access";
  d.providers[0].models[0].options = [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [
        { id: "low", label: "low", isDefault: true },
        { id: "high", label: "high" },
      ],
    },
  ];
  f.store.set("selection", { ...selection, options: { reasoningEffort: "high" } });
  f.store.set("preferences", { hapstack: true, customInstructions: "Report concise evidence." });
  const t3 = fakeT3(t, f.store);
  t3.discover = async () => d;
  t3.connection = () => f.store.get("connection");
  let engine = new Engine(f.store, t3);
  await engine.submit("First request.", "context-request-0001");
  await settled(engine, "context-request-0001");
  const launch = t3.calls.find((c) => c.name === "t3_thread_launch");
  assert.ok(launch);
  assert.equal(launch.args.runtimeMode, "full-access");
  assert.ok(isRecord(launch.args.modelSelection));
  assert.deepEqual(launch.args.modelSelection.options, [{ id: "reasoningEffort", value: "high" }]);
  assert.match(
    String(t3.calls.find((c) => c.name === "t3_thread_send")!.args.message),
    /Report concise evidence/,
  );
  const store = f.reopen();
  t.mock.method(t3, "catalog", () => f.store.get("discovery"));
  engine = new Engine(store, t3);
  await engine.submit("Continue the discussion.", "context-request-0002");
  await settled(engine, "context-request-0002");
  const followup = t3.calls.filter((c) => c.name === "t3_thread_send").at(-1)!.args.message;
  assert.doesNotMatch(
    String(followup),
    /Tot coordinator instructions|recentConversation|Hapstack .*included/,
  );
  assert.match(String(followup), /Continue the discussion/);
  assert.equal(t3.calls.filter((c) => c.name === "t3_thread_launch").length, 1);
  store.set("preferences", { hapstack: false, customInstructions: "Report concise evidence." });
  await engine.submit("Use the changed policy.", "context-request-0003");
  await settled(engine, "context-request-0003");
  assert.match(
    String(t3.calls.filter((c) => c.name === "t3_thread_send").at(-1)!.args.message),
    /Hapstack is disabled/,
  );
});

test("agents inventory excludes coordinator and completed threads while retaining real provider identities", async (t) => {
  const f = fixture(t);
  f.store.put("coordinators", {
    id: "coordinator",
    project_id: "p1",
    selection: "{}",
    title: "Tot",
    thread_id: "coordinator-thread",
    launch_state: "ready",
  });
  const data = await agents(
    testClient(t, f.store, {
      async call(name: string, _args) {
        if (name === "t3_project_list") return { projects: [{ id: "p1", title: "One" }] };
        return {
          threads: [
            {
              threadId: "coordinator-thread",
              title: "Tot",
              status: "running",
              updatedAt: "2026-10-17T00:00:00Z",
            },
            {
              threadId: "worker",
              title: "Actual worker",
              parentThreadId: "coordinator-thread",
              providerInstanceId: "provider",
              model: "real-model",
              status: "waiting",
              updatedAt: "2026-10-17T00:00:00Z",
            },
            { threadId: "finished", title: "Finished", status: "completed" },
          ],
        };
      },
    }),
    f.store,
  );
  assert.equal(data.agents.length, 1);
  assert.equal(data.agents[0].threadId, "worker");
  assert.equal(data.agents[0].ownedByTot, true);
  assert.equal(data.agents[0].providerInstanceId, "provider");
  assert.deepEqual(
    workerReferences([
      { type: "user_message", text: '{"childThreadId":"fake"}' },
      {
        type: "dynamic_tool",
        text: JSON.stringify({
          toolName: "mcp__t3_code__delegate_task",
          output: { content: [{ text: JSON.stringify({ childThreadId: "real-child" }) }] },
        }),
      },
    ]),
    ["real-child"],
  );
});

test("bounded assignment, model selection, durable result and workspace memory survive restart", async (t) => {
  const f = fixture(t);
  const t3 = fakeT3(t, f.store);
  const e = new Engine(f.store, t3);
  const id = "assignment-00000001";
  await e.submit("Inspect the README without editing.", id);
  await settled(e, id);
  assert.equal(e.work(id).status, "completed");
  assert.equal(e.work(id).result, "README inspected.");
  assert.equal(f.store.all("knowledge")[0].project_id, WORKSPACE_ID);
  assert.equal(t3.calls.find((c) => c.name === "t3_thread_launch")!.args.scratch, true);
  assert.equal(t3.calls.find((c) => c.name === "t3_thread_launch")!.args.projectId, undefined);
  const launchedModel = t3.calls.find((c) => c.name === "t3_thread_launch")!.args.modelSelection;
  assert.ok(isRecord(launchedModel));
  assert.equal(launchedModel.model, "real-model");
  const s = f.reopen();
  const resumed = new Engine(s, t3);
  resumed.recover();
  assert.equal(s.all("messages").length, 2);
  assert.equal(resumed.work(id).thread_id, "thread-one");
  assert.equal(t3.calls.filter((c) => c.name === "t3_thread_launch").length, 1);
});

test("lost send response reconciles durable message after process restart without resending", async (t) => {
  const f = fixture(t);
  let prompt = "";
  const broken = fakeT3(t, f.store, {
    t3_thread_send(args) {
      assert.ok(typeof args.message === "string");
      prompt = args.message;
      throw new Error("Transport lost after acceptance");
    },
  });
  const first = new Engine(f.store, broken);
  const id = "assignment-00000002";
  await first.submit("Read README.", id);
  await settled(first, id);
  assert.equal(first.work(id).status, "recovering");
  const store = f.reopen();
  const recovered = fakeT3(t, store, {
    t3_thread_read() {
      return {
        thread: { projectId: "scratch-project", status: "completed" },
        recentRuns: [{ runId: "recovered-run", status: "completed" }],
        items: [
          { itemId: "u", createdBy: "user", text: prompt, runId: "recovered-run", messageId: "m" },
          {
            itemId: "a",
            createdBy: "agent",
            type: "assistant_message",
            runId: "recovered-run",
            text: "Recovered the real result.",
            status: "completed",
          },
        ],
        hasMore: false,
      };
    },
  });
  const second = new Engine(store, recovered);
  second.recover();
  await settled(second, id);
  assert.equal(second.work(id).result, "Recovered the real result.");
  assert.equal(recovered.calls.filter((c) => /launch|send/.test(c.name)).length, 0);
});

test("ambiguous launch is never blindly retried", async (t) => {
  const f = fixture(t);
  const firstT3 = fakeT3(t, f.store, {
    t3_thread_launch() {
      throw new Error("Lost launch response");
    },
  });
  const first = new Engine(f.store, firstT3);
  const id = "assignment-00000003";
  await first.submit("Inspect.", id);
  await settled(first, id);
  const secondT3 = fakeT3(t, f.store, {
    t3_thread_list() {
      return { threads: [], nextCursor: null };
    },
  });
  const second = new Engine(f.store, secondT3);
  second.recover();
  await settled(second, id);
  assert.equal(
    secondT3.calls.some((c) => c.name === "t3_thread_launch"),
    false,
  );
  assert.match(String(second.work(id).error), /will not launch a duplicate/);
});

test("Hapstack toggle affects future prompts and project histories stay scoped", (t) => {
  const f = fixture(t);
  const e = new Engine(f.store, fakeT3(t, f.store));
  f.store.put("messages", {
    id: "private",
    project_id: "other-project",
    role: "user",
    text: "Unrelated private history",
    created_at: new Date().toISOString(),
  });
  assert.match(e.prompt("id", discovery.projects[0], "Do work"), /included and enabled/);
  f.store.set("preferences", { hapstack: false });
  const prompt = e.prompt("id", discovery.projects[0], "Do work");
  assert.match(String(prompt), /Hapstack is disabled/);
  assert.doesNotMatch(String(prompt), /Unrelated private history/);
});

test("response preferences change standing context without reinjecting it every turn", (t) => {
  const f = fixture(t);
  const e = new Engine(f.store, fakeT3(t, f.store));
  const project = { id: WORKSPACE_ID, title: "Workspace" };
  const coordinator = {
    id: "coordinator",
    selection: "{}",
    project_id: WORKSPACE_ID,
    title: "Tot",
    thread_id: null,
    launch_state: "new",
  };
  const first = e.preparePrompt("one", project, "Hello", discovery, coordinator);
  assert.match(String(first.prompt), /Keep replies concise/);
  f.store.set("coordinator-context:coordinator", first.snapshot);
  assert.doesNotMatch(
    String(e.preparePrompt("two", project, "Continue", discovery, coordinator).prompt),
    /Response preferences:/,
  );
  f.store.set("preferences", { detailedReplies: true, progressUpdates: false });
  const changed = e.preparePrompt("three", project, "Continue", discovery, coordinator);
  assert.match(String(changed.prompt), /Give detailed replies/);
  assert.match(String(changed.prompt), /Keep routine progress narration quiet/);
  assert.doesNotMatch(String(changed.prompt), /"recentConversation":/);
  assert.notEqual(changed.snapshot.policy, first.snapshot.policy);
});

test("duplicate browser submit does not create another work record", async (t) => {
  const f = fixture(t);
  const t3 = fakeT3(t, f.store);
  const e = new Engine(f.store, t3);
  const id = "assignment-00000004";
  await e.submit("Read README.", id);
  await e.submit("Read README.", id);
  await settled(e, id);
  assert.equal(f.store.all("work").length, 1);
  assert.equal(t3.calls.filter((c) => c.name === "t3_thread_send").length, 1);
});

test("T3 errors are failures, never successful results", async (t) => {
  const f = fixture(t);
  const t3 = fakeT3(t, f.store, {
    t3_thread_read() {
      return {
        thread: { projectId: "scratch-project" },
        recentRuns: [{ runId: "run-one", status: "failed" }],
        hasMore: false,
        items: [
          {
            itemId: "error",
            runId: "run-one",
            createdBy: "system",
            type: "provider_error",
            status: "failed",
            text: "Provider authentication failed",
          },
        ],
      };
    },
  });
  const e = new Engine(f.store, t3);
  const id = "assignment-00000005";
  await e.submit("Inspect.", id);
  await settled(e, id);
  assert.equal(e.work(id).status, "failed");
  assert.match(String(e.work(id).result), /Provider authentication failed/);
});

test("MCP OAuth callback validates state and issuer before accepting any token", async (t) => {
  const f = fixture(t);
  const t3 = new T3(f.store, {
    fetchImpl: async () => {
      throw new Error("Must not exchange");
    },
  });
  f.store.set("pendingAuth", {
    state: "expected",
    createdAt: Date.now(),
    metadata: { issuer: "http://127.0.0.1:3773" },
  });
  await assert.rejects(t3.finishAuth(new URLSearchParams({ state: "wrong" })), /expired/);
  await assert.rejects(
    t3.finishAuth(new URLSearchParams({ state: "expected", iss: "http://evil.test" })),
    /issuer/,
  );
  assert.throws(() => validateEndpoint("http://evil.test"), /loopback/);
});

test("external MCP initializes before tool calls and retains its negotiated HTTP session", async (t) => {
  const f = fixture(t);
  f.store.set("connection", {
    credentialId: "own-credential",
    endpoint: "http://127.0.0.1:3773",
    token: "test-token",
    expiresAt: Date.now() + 60000,
    environmentId: "env",
  });
  const calls: { payload: Record<string, unknown>; headers: Headers }[] = [];
  const t3 = new T3(f.store, {
    fetchImpl: async (url, options) => {
      if (String(url).includes(".well-known"))
        return new Response(
          JSON.stringify({ environmentId: "env", orchestrationProtocolVersion: 2 }),
        );
      assert.ok(options && typeof options.body === "string");
      const payload: unknown = JSON.parse(options.body);
      assert.ok(isRecord(payload));
      calls.push({ payload, headers: new Headers(options.headers) });
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: payload.id,
          result:
            payload.method === "initialize"
              ? { protocolVersion: "2025-06-18" }
              : { structuredContent: { providers: [] } },
        }),
        { headers: { "content-type": "application/json", "mcp-session-id": "session-one" } },
      );
    },
  });
  await t3.call("orchestrator_capabilities");
  assert.equal(calls[0].payload.method, "initialize");
  assert.equal(calls[1].payload.method, "notifications/initialized");
  assert.equal(calls[2].payload.method, "tools/call");
  assert.equal(calls[2].headers.get("mcp-session-id"), "session-one");
  assert.equal(
    validateEndpoint("https://example.test", "https://example.test"),
    "https://example.test",
  );
});

test("a T3 restart reopens the MCP session with the same authorization", async (t) => {
  const f = fixture(t);
  f.store.set("connection", {
    credentialId: "own-credential",
    endpoint: "http://127.0.0.1:3773",
    token: "test-token",
    expiresAt: Date.now() + 60000,
    environmentId: "env",
  });
  const calls: { method: unknown; session: string | null }[] = [];
  let ready = false;
  const t3 = new T3(f.store, {
    fetchImpl: async (url, options) => {
      if (String(url).includes(".well-known"))
        return new Response(
          JSON.stringify({ environmentId: "env", orchestrationProtocolVersion: 2 }),
        );
      assert.ok(options && typeof options.body === "string");
      const payload: unknown = JSON.parse(options.body);
      assert.ok(isRecord(payload));
      calls.push({
        method: payload.method,
        session: new Headers(options.headers).get("mcp-session-id"),
      });
      if (payload.method === "notifications/initialized")
        return new Response(null, { status: 202 });
      if (!ready && payload.method !== "initialize")
        return new Response("missing session", { status: 404 });
      if (payload.method === "initialize") ready = true;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: payload.id,
          result:
            payload.method === "initialize"
              ? { protocolVersion: "2025-06-18" }
              : { structuredContent: { ok: true } },
        }),
        { headers: { "content-type": "application/json", "mcp-session-id": "session-two" } },
      );
    },
  });
  t3.credentialId = "own-credential";
  t3.sessionId = "session-old";
  t3.initializing = Promise.resolve({});
  t3.verifiedAt = Date.now();
  assert.deepEqual(await t3.call("t3_pending_request_list", { threadId: "thread" }), { ok: true });
  assert.deepEqual(
    calls.map((call) => [call.method, call.session]),
    [
      ["tools/call", "session-old"],
      ["initialize", null],
      ["notifications/initialized", "session-two"],
      ["tools/call", "session-two"],
    ],
  );
});

test("model-only setup includes all authorized projects and keeps project memory labelled", async (t) => {
  const f = fixture(t);
  f.store.put("knowledge", {
    project_id: "p2",
    text: "Project two uses its own release rules.",
    updated_at: new Date().toISOString(),
  });
  f.store.put("messages", {
    id: "revoked-history",
    project_id: "not-authorized",
    role: "user",
    text: "Private unavailable project history",
    created_at: new Date().toISOString(),
  });
  const e = new Engine(f.store, fakeT3(t, f.store));
  const id = "workspace-request-0001";
  await e.submit("Plan the next step for Project two.", id);
  await settled(e, id);
  assert.equal(e.work(id).project_id, WORKSPACE_ID);
  assert.match(String(e.work(id).prompt), /projects\/one/);
  assert.match(String(e.work(id).prompt), /projects\/two/);
  assert.match(String(e.work(id).prompt), /Project two uses its own release rules/);
  assert.doesNotMatch(String(e.work(id).prompt), /Private unavailable project history/);
});

test("workspace results persist project facts only for authorized project IDs", async (t) => {
  const f = fixture(t);
  const t3 = fakeT3(t, f.store, {
    t3_thread_send() {
      return { runId: "run-one", messageId: "m", status: "completed" };
    },
    t3_thread_read() {
      return {
        thread: { projectId: "scratch-project" },
        recentRuns: [{ runId: "run-one", status: "completed" }],
        hasMore: false,
        items: [
          {
            itemId: "a",
            createdBy: "agent",
            type: "assistant_message",
            runId: "run-one",
            text: 'Done.<tot-memory>Workspace priority.</tot-memory><tot-project-memory project-id="p2">Project two facts.</tot-project-memory><tot-project-memory project-id="forbidden">Do not save.</tot-project-memory>',
          },
        ],
      };
    },
  });
  const e = new Engine(f.store, t3);
  const id = "workspace-memory-0001";
  await e.submit("Remember the priorities.", id);
  await settled(e, id);
  assert.equal(e.work(id).result, "Done.");
  assert.equal(f.store.all("knowledge", "project_id=?", "p2")[0].text, "Project two facts.");
  assert.equal(f.store.all("knowledge", "project_id=?", "forbidden").length, 0);
});

test("MCP uses the matching response when a stream carries other messages", async (t) => {
  const f = fixture(t);
  f.store.set("connection", {
    credentialId: "cred",
    endpoint: "http://127.0.0.1:3773",
    token: "fixture",
    expiresAt: Date.now() + 60000,
    environmentId: "env",
  });
  const client = new T3(f.store, {
    fetchImpl: async (_url, options) => {
      const { id } = JSON.parse(String(options?.body));
      const frames = [
        { id: "server-request", method: "ping" },
        { id, result: { structuredContent: "matched" } },
        { id: id + 1, result: { structuredContent: "other" } },
      ]
        .map((message) => "data: " + JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n\n")
        .join("");
      return new Response(frames, { headers: { "content-type": "text/event-stream" } });
    },
  });
  assert.equal((await client.request("tools/call", {}, 1000)).structuredContent, "matched");
});
