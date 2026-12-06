import { runtimeSource } from "../src/runtime-source.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { reportWorker } from "../src/worker-reporting.ts";
import { spawn } from "node:child_process";
import { runInNewContext } from "node:vm";
import * as webpush from "web-push";
import type { PendingInputConnections } from "../src/pending-input.ts";
import type { PairedDevice } from "../src/shared/pairing.ts";
import type { Pairing } from "../src/pairing.ts";
import { T3 } from "../src/t3.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import { Store } from "../src/store.ts";
import { pairingCommand } from "../src/pairing.ts";
import { PushNotifications, checkedSubscription } from "../src/push.ts";

const keys = webpush.generateVAPIDKeys();
const env = {
  TOT_PUSH_ENABLED: "1",
  TOT_PUSH_SUBJECT: "mailto:operator@example.com",
  TOT_PUSH_PUBLIC_KEY: keys.publicKey,
  TOT_PUSH_PRIVATE_KEY: keys.privateKey,
};
const subscription = (id = "device") => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
  expirationTime: null,
  keys: { p256dh: keys.publicKey, auth: Buffer.alloc(16, 1).toString("base64url") },
});

function fixture(t: test.TestContext, sendOverride?: () => unknown) {
  const directory = mkdtempSync(join(tmpdir(), "tot-push-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  let clock = Date.now(),
    status = "running",
    environment = "regular",
    project = "project",
    pendingCount = 0,
    requests: ReturnType<PendingInputConnections["view"]> = [];
  const sent: {
      sub: webpush.PushSubscription;
      body: { body: string; url: string };
      options: webpush.RequestOptions;
    }[] = [],
    calls: { tool: T3ToolName; input: Record<string, unknown> }[] = [],
    devices: PairedDevice[] = [];
  const worker = new T3(store);
  t.mock.method(worker, "connection", () => ({ environmentId: environment }));
  t.mock.method(worker, "call", async (tool: T3ToolName, input: Record<string, unknown>) => {
    calls.push({ tool, input });
    return {
      thread: { threadId: "worker", projectId: project, pendingRequestCount: pendingCount },
      recentRuns: [
        {
          runId: "run",
          status,
          completedAt: ["completed", "failed"].includes(status)
            ? new Date(clock).toISOString()
            : null,
        },
      ],
    };
  });
  const pairing: Pick<Pairing, "instanceId" | "devices" | "active"> = {
    instanceId: "tot-instance",
    devices: () => devices,
    active: (device): device is PairedDevice =>
      !!device && !device.revokedAt && (device.expiresAt ?? 0) > clock,
  };
  const pending = { view: () => requests };
  const send = async (
    sub: webpush.PushSubscription,
    body: string,
    options: webpush.RequestOptions,
  ) => {
    sent.push({ sub, body: JSON.parse(body), options });
    if (sendOverride) return sendOverride();
    return { statusCode: 201 };
  };
  const service = () =>
    new PushNotifications(store, worker, pending, pairing, { env, send, now: () => clock });
  const push = service();
  store.put("work", {
    id: "owner",
    project_id: "project",
    coordinator_id: "tot",
    request: "",
    prompt: "",
    status: "waiting_for_workers",
    activity: "[]",
    created_at: new Date(clock).toISOString(),
    updated_at: new Date(clock).toISOString(),
  });
  store.set("work-worker-environment:owner", "regular");
  store.set("workers:owner", [
    {
      environmentId: "regular",
      threadId: "worker",
      runId: "run",
      projectId: "project",
      status: "running",
    },
  ]);
  store.set("discovery", { environmentId: "regular", projects: [{ id: "project" }] });
  const subscribe = (id = "device", owner = "browser:a", device: PairedDevice | null = null) =>
    push.subscribe(owner, "https://tot.example", { device }, { subscription: subscription(id) });
  return {
    store,
    worker,
    pairing,
    push,
    service,
    sent,
    calls,
    devices,
    subscribe,
    advance: () => {
      clock += 16000;
    },
    status: (value: string) => {
      status = value;
    },
    environment: (value: string) => {
      environment = value;
    },
    project: (value: string) => {
      project = value;
    },
    questions: (value: Partial<ReturnType<PendingInputConnections["view"]>[number]>[]) => {
      pendingCount = value.length;
      requests = value.map((request) => ({
        key: "regular:worker:question",
        title: "Question",
        questions: [],
        error: undefined,
        environmentId: "regular",
        threadId: "worker",
        requestId: "question",
        status: "pending",
        firstSeenAt: new Date(clock).toISOString(),
        ...request,
      }));
    },
  };
}

test("exact worker evidence produces one private terminal event across duplicate polls and restart", async (t) => {
  const f = fixture(t);
  f.subscribe();
  await f.push.poll();
  assert.equal(f.sent.length, 0);
  f.status("completed");
  f.advance();
  await Promise.all([f.push.poll(), f.push.poll()]);
  f.advance();
  await f.service().poll();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].body.body, "Project work finished. Open Tot to review the result.");
  assert.equal(
    f.sent[0].body.url,
    "/?pushThread=worker&pushEnvironment=regular&pushInstance=tot-instance",
  );
  assert.equal(f.sent[0].options.TTL, 3600);
  assert.equal(f.calls[0].tool, "t3_thread_read");
  assert.equal(f.store.db.prepare("SELECT state FROM push_deliveries").get()?.state, "accepted");
  f.subscribe("new-device", "browser:b");
  f.advance();
  await f.push.poll();
  assert.equal(f.sent.length, 1, "a new device never receives old events");
});

test("failed runs never claim success and routine waiting, cancellation and mismatched sources do not notify", async (t) => {
  const f = fixture(t);
  f.subscribe();
  f.status("waiting");
  await f.push.poll();
  assert.equal(f.sent.length, 0);
  f.status("failed");
  f.advance();
  await f.push.poll();
  assert.equal(f.sent[0].body.body, "Project work stopped with an error. Open Tot to review it.");
  const cancelled = fixture(t);
  cancelled.subscribe();
  cancelled.status("cancelled");
  await cancelled.push.poll();
  assert.equal(cancelled.sent.length, 0);
  const wrong = fixture(t);
  wrong.subscribe();
  wrong.status("completed");
  wrong.project("unrelated");
  await wrong.push.poll();
  assert.equal(wrong.sent.length, 0);
  wrong.project("project");
  wrong.environment("other");
  wrong.advance();
  await wrong.push.poll();
  assert.equal(wrong.sent.length, 0);
});

test("verified questions deduplicate schema changes and block a false finished alert", async (t) => {
  const f = fixture(t);
  f.subscribe();
  f.advance();
  f.status("completed");
  f.questions([{ schemaHash: "first" }]);
  await f.push.poll();
  assert.deepEqual(
    f.sent.map((row) => row.body.body),
    ["Project work needs your input. Open Tot to respond."],
  );
  f.questions([{ schemaHash: "changed" }]);
  f.advance();
  await f.push.poll();
  assert.equal(f.sent.length, 1);
  f.questions([{ requestId: "unverified", status: "unverified" }]);
  f.advance();
  await f.push.poll();
  assert.equal(f.sent.length, 1);
  f.questions([]);
  f.advance();
  await f.push.poll();
  assert.equal(f.sent.length, 2);
});

test("404 and 410 remove expired subscriptions while errors remain failed or uncertain without duplicates", async (t) => {
  for (const code of [404, 410, 503, null]) {
    const f = fixture(t, () => {
      throw Object.assign(new Error("transport failure"), code ? { statusCode: code } : {});
    });
    f.subscribe();
    f.status("completed");
    f.advance();
    await f.push.poll();
    f.advance();
    await f.service().poll();
    assert.equal(f.sent.length, 1);
    assert.equal(
      f.store.db.prepare("SELECT state FROM push_deliveries").get()?.state,
      code === 404 || code === 410 ? "expired" : code ? "failed" : "uncertain",
    );
    assert.equal(
      f.push.status("browser:a", "https://tot.example").subscriptions.length,
      code === 404 || code === 410 ? 0 : 1,
    );
  }
});

test("subscription ownership, baseline, revoked grants and invalid endpoints fail closed", async (t) => {
  const f = fixture(t);
  f.subscribe();
  assert.throws(() => f.subscribe("device", "browser:b"), /another device/);
  assert.equal(f.push.status("browser:b", "https://tot.example").subscriptions.length, 0);
  f.push.unsubscribe("browser:b", "https://tot.example", { endpoint: subscription().endpoint });
  assert.equal(f.push.status("browser:a", "https://tot.example").subscriptions.length, 1);
  f.push.unsubscribe("browser:a", "https://tot.example", { endpoint: subscription().endpoint });
  assert.equal(f.push.status("browser:a", "https://tot.example").subscriptions.length, 0);
  for (const endpoint of [
    "http://127.0.0.1/send",
    "https://127.0.0.1/send",
    "https://fcm.googleapis.com.evil.example/send",
    "https://fcm.googleapis.com:8443/send",
    "https://user@fcm.googleapis.com/send",
  ])
    assert.throws(() => checkedSubscription({ ...subscription(), endpoint }));
  assert.throws(() => checkedSubscription({ ...subscription(), expirationTime: 1 }), /expired/);
  const device: PairedDevice = {
    deviceId: "paired",
    expiresAt: Date.now() + 100000,
    instanceId: "tot-instance",
    endpoint: "https://tot.example",
    origin: "https://tot.example",
    label: "Fixture",
    deviceLabel: "Fixture",
    scopes: ["control"],
    createdAt: Date.now(),
    revokedAt: null,
    tokenHash: "fixture",
  };
  f.devices.push(device);
  f.subscribe("paired", "paired:paired", device);
  device.revokedAt = 1;
  f.status("completed");
  f.advance();
  await f.push.poll();
  assert.equal(f.sent.length, 0);
  assert.equal(f.push.status("paired:paired", "https://tot.example").subscriptions.length, 0);
  const old = fixture(t);
  old.store.set("workers:owner", [
    {
      environmentId: "regular",
      threadId: "worker",
      runId: "run",
      projectId: "project",
      status: "completed",
    },
  ]);
  old.subscribe();
  old.status("completed");
  await old.push.poll();
  assert.equal(old.sent.length, 0);
});

test("incomplete host configuration never enables subscriptions or delivery", (t) => {
  const f = fixture(t);
  const off = new PushNotifications(f.store, f.worker, { view: () => [] }, f.pairing, {
    env: { ...env, TOT_PUSH_PRIVATE_KEY: "" },
  });
  assert.equal(off.status("browser:a", "https://tot.example").configured, false);
  assert.throws(
    () => off.subscribe("browser:a", "https://tot.example", {}, { subscription: subscription() }),
    /not configured/,
  );
});

test("service worker shows visible notifications and focuses the exact same-origin app without reloading a draft", async () => {
  interface WorkerEvent {
    data?: { json: () => unknown };
    notification?: { close: () => void; data: { url: string } };
    waitUntil: (promise: Promise<unknown>) => void;
  }
  const handlers: Record<string, (event: WorkerEvent) => void> = {},
    shown: { title: string; options: NotificationOptions & { data: { url: string } } }[] = [],
    opened: string[] = [],
    messages: { type: string; url: string }[] = [];
  let focused = 0,
    work: Promise<unknown> | undefined;
  const self = {
    location: { origin: "https://tot.example" },
    addEventListener: (type: string, callback: (event: WorkerEvent) => void) => {
      handlers[type] = callback;
    },
    registration: {
      showNotification: async (
        title: string,
        options: NotificationOptions & { data: { url: string } },
      ) => shown.push({ title, options }),
    },
    clients: {
      matchAll: async () => [
        {
          url: "https://tot.example/",
          focus: async () => {
            focused++;
          },
          postMessage: (message: { type: string; url: string }) => messages.push(message),
        },
      ],
      openWindow: async (url: string) => opened.push(url),
    },
  };
  runInNewContext(
    runtimeSource(readFileSync(new URL("../public/push-worker.ts", import.meta.url), "utf8")),
    { self, URL },
  );
  assert.equal(handlers.fetch, undefined);
  handlers.push({
    data: {
      json: () => ({ body: "Project work needs your input.", url: "https://evil.example/" }),
    },
    waitUntil: (promise) => {
      work = promise;
    },
  });
  await work;
  assert.equal(shown[0].options.data.url, "https://tot.example/");
  handlers.notificationclick({
    notification: { close() {}, data: { url: "/?pushThread=worker" } },
    waitUntil: (promise) => {
      work = promise;
    },
  });
  await work;
  assert.equal(focused, 1);
  assert.equal(opened.length, 0);
  assert.equal(messages[0].url, "https://tot.example/?pushThread=worker");
  self.clients.matchAll = async () => [];
  handlers.notificationclick({
    notification: { close() {}, data: { url: "/?pushThread=worker" } },
    waitUntil: (promise) => {
      work = promise;
    },
  });
  await work;
  assert.deepEqual(opened, ["https://tot.example/?pushThread=worker"]);
});

test("real subscription routes preserve auth, origin, request-header and paired-device scopes", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-push-api-"));
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const address = listener.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--no-warnings", "src/server.ts"], {
    env: {
      ...process.env,
      ...env,
      TOT_APP_SERVICE_LEASE: "",
      TOT_DATA_DIR: directory,
      TOT_PORT: String(port),
      TOT_PUBLIC_ORIGIN: origin,
      TOT_ALLOWED_ORIGINS: "",
      TOT_T3_PUBLIC_ENDPOINT: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    await new Promise<void>((resolve) => {
      child.once("exit", resolve);
      child.kill();
    });
    rmSync(directory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Isolated Tot did not start.")), 15000);
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("Isolated Tot exited."));
    });
    child.stdout.on("data", (data) => {
      if (data.toString().includes("Tot is ready")) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  const read = await fetch(`${origin}/api/push`);
  assert.equal(read.status, 200);
  assert.equal((await read.json()).configured, true);
  const logo = readFileSync(new URL("../public/assets/pwa/tot-v4-180.png", import.meta.url));
  assert.equal(logo.readUInt32BE(16), 180);
  assert.equal(logo.readUInt32BE(20), 180);
  for (const path of [
    "/apple-touch-icon.png",
    "/apple-touch-icon-precomposed.png",
    "/code/apple-touch-icon.png",
    "/code/tot-icon.png",
  ]) {
    const icon = await fetch(`${origin}${path}`);
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await icon.arrayBuffer()), logo);
    const head = await fetch(`${origin}${path}`, { method: "HEAD" });
    assert.equal(head.status, 200, `HEAD ${path}`);
    assert.equal(head.headers.get("content-type"), "image/png");
    assert.equal(Number(head.headers.get("content-length")), logo.length);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
  }
  const brandHead = await fetch(`${origin}/assets/pwa/tot-v4-180.png`, { method: "HEAD" });
  assert.equal(brandHead.status, 200);
  // The web build writes both manifests; a source-only checkout serves the fallback page.
  const built = existsSync(new URL("../dist/manifest-light.webmanifest", import.meta.url));
  if (!built) t.diagnostic("No web build: manifest HEAD checks skipped.");
  for (const path of [
    "/",
    "/code/",
    ...(built ? ["/manifest.webmanifest", "/manifest-light.webmanifest"] : []),
  ]) {
    const head = await fetch(`${origin}${path}`, { method: "HEAD" });
    assert.equal(head.status, 200, `HEAD ${path}`);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
  }
  for (const path of ["/api/state", "/auth/callback"])
    assert.equal((await fetch(`${origin}${path}`, { method: "HEAD" })).status, 405);
  const legacyManifest = await fetch(`${origin}/code/manifest.webmanifest`, { redirect: "manual" });
  assert.equal(legacyManifest.status, 307);
  assert.equal(legacyManifest.headers.get("location"), "/manifest.webmanifest");
  const cookieHeader = read.headers.get("set-cookie");
  assert.ok(cookieHeader);
  const cookie = cookieHeader.split(";")[0];
  const headers = {
    Origin: origin,
    Cookie: cookie,
    "content-type": "application/json",
    "x-tot-request": "1",
  };
  const write = (path: string, override = {}) =>
    fetch(`${origin}${path}`, {
      method: "POST",
      headers: { ...headers, ...override },
      body: JSON.stringify({ subscription: subscription(), endpoint: subscription().endpoint }),
    });
  assert.equal(
    (await write("/api/push/subscribe", { Origin: "https://evil.example" })).status,
    403,
  );
  assert.equal((await write("/api/push/subscribe", { "x-tot-request": "0" })).status, 403);
  const subscribed = await write("/api/push/subscribe");
  assert.equal(subscribed.status, 200, await subscribed.text());
  assert.equal(
    (await (await fetch(`${origin}/api/push`, { headers: { Cookie: cookie } })).json())
      .subscriptions.length,
    1,
  );
  assert.equal((await (await fetch(`${origin}/api/push`)).json()).subscriptions.length, 0);
  const frontend = "https://paired.example";
  async function pair(access: string) {
    const invite = await pairingCommand(directory, { command: "grant", origin: frontend, access });
    const response = await fetch(`${origin}/pairing/exchange`, {
      method: "POST",
      headers: {
        Origin: frontend,
        "X-Tot-Instance": invite.instanceId,
        "content-type": "application/json",
      },
      body: JSON.stringify({ code: invite.code, deviceLabel: "Push test" }),
    });
    assert.equal(response.status, 201);
    return response.json();
  }
  const reader = await pair("read");
  const auth = (record: { accessToken: string; instanceId: string }) => ({
    Origin: frontend,
    Authorization: `Bearer ${record.accessToken}`,
    "X-Tot-Instance": record.instanceId,
  });
  assert.equal((await write("/api/push/subscribe", auth(reader))).status, 403);
  const controller = await pair("control");
  assert.equal(
    (await write("/api/push/subscribe", auth(controller))).status,
    400,
    "another device cannot steal a subscription",
  );
  await pairingCommand(directory, { command: "revoke", deviceId: controller.deviceId });
  assert.equal((await fetch(`${origin}/api/push`, { headers: auth(controller) })).status, 401);
  assert.equal((await write("/api/push/unsubscribe")).status, 200);
});

const waitRecord = (extra: Record<string, unknown> = {}) => ({
  key: "task-wake:budget",
  workId: "owner",
  environmentId: "regular",
  projectId: "project",
  threadId: "worker",
  runId: "run",
  kind: "usage-reset",
  identity: "usage-reset:x",
  reason: "Provider budget reached. Continue the same authorized scope after its reset.",
  at: "2026-10-21T10:00:00.000Z",
  timeZone: "UTC",
  phase: "waiting",
  recordedAt: "2026-10-20T00:00:00Z",
  providerInstanceId: "codex",
  ...extra,
});
const reviewRecord = (
  f: ReturnType<typeof fixture>,
  needs: string,
  recordedAt: string,
  kind = "device",
) =>
  f.store.set("task-review:owner", {
    status: "required",
    kind,
    needs,
    workId: "owner",
    workersBasis: createHash("sha256")
      .update(JSON.stringify(f.store.get("workers:owner", [])))
      .digest("hex"),
    recordedAt,
  } as never);
const failedWorker = (f: ReturnType<typeof fixture>) =>
  f.store.set("workers:owner", [
    {
      environmentId: "regular",
      threadId: "worker",
      runId: "run",
      projectId: "project",
      status: "failed",
    },
  ]);

test("actionable task events notify once, never for history, and name their action", async (t) => {
  const f = fixture(t);
  failedWorker(f);
  f.store.set("task-budget-wait:owner", waitRecord() as never);
  f.subscribe();
  await f.push.poll();
  assert.equal(f.sent.length, 0, "a wait that already existed is a baseline, not news");
  f.store.set("task-budget-wait:owner", waitRecord({ at: "2026-10-22T10:00:00.000Z" }) as never);
  f.advance();
  await Promise.all([f.push.poll(), f.push.poll()]);
  f.advance();
  await f.service().poll();
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].body.body, /usage limit\. It resumes at Thu, 22 Oct 2026 10:00:00 GMT\./);
  assert.equal(f.sent[0].body.url, "/");
  f.store.set(
    "task-budget-wait:owner",
    waitRecord({
      at: "2026-10-22T10:30:00.000Z",
      probes: 6,
      reason: "Provider budget reached and no reset time was reported. Resume this work manually.",
    }) as never,
  );
  f.advance();
  await f.push.poll();
  assert.match(f.sent[1].body.body, /no reset time\. Open Tot to resume it\./);
});

test("a needed human check and a pull request ready for review notify, and a ready pull request is never a merge", async (t) => {
  const f = fixture(t);
  f.subscribe();
  reviewRecord(f, "Check the send button on the iPhone", "2026-10-20T01:00:00Z");
  f.store.set("pull-request-cards", [
    {
      id: "github.com/o/r#5",
      workId: "owner",
      linkedThreadId: "worker",
      title: "Compact the send button",
      state: "open",
      isDraft: false,
      checks: { total: 2, passed: 2, failed: 0, pending: 0 },
    },
    {
      id: "github.com/o/r#6",
      workId: "owner",
      linkedThreadId: "worker",
      title: "Still running",
      state: "open",
      checks: { total: 2, passed: 1, failed: 0, pending: 1 },
    },
    {
      id: "github.com/o/r#7",
      workId: "owner",
      linkedThreadId: "tot-thread",
      title: "On the shared thread",
      state: "open",
      checks: { total: 1, passed: 1, failed: 0, pending: 0 },
    },
  ] as never);
  f.advance();
  await f.push.poll();
  assert.deepEqual(f.sent.map((entry) => entry.body.body).sort(), [
    "Needs your check: Check the send button on the iPhone",
    "Pull request ready: Compact the send button. Open Tot to review it. Nothing is merged.",
  ]);
  const link = (url: string) => ({
    prId: "github.com/o/r#7",
    taskId: "owner",
    url,
    linkedAt: "now",
  });
  f.store.set("task-pr-links", [link("https://github.com/o/r/pull/7")]);
  f.advance();
  await f.push.poll();
  assert.equal(
    f.sent.length,
    3,
    "an explicit link makes the shared-thread pull request the task's",
  );
});

test("a device that is showing Tot, or a muted kind, gets no notification", async (t) => {
  const f = fixture(t);
  f.subscribe("device", "browser:a");
  f.push.focus("browser:a", { focused: true });
  reviewRecord(f, "Pick the release name", "2026-10-20T01:00:00Z", "decision");
  f.advance();
  await f.push.poll();
  assert.equal(f.sent.length, 0);
  assert.equal(f.store.db.prepare("SELECT state FROM push_deliveries").get()?.state, "focused");
  f.advance();
  f.advance();
  f.advance();
  await f.push.poll();
  assert.equal(f.sent.length, 0, "the focused event is settled, not queued for later");
  f.push.focus("browser:a", { focused: false });
  f.store.set("push-muted-kinds", ["needs-human"]);
  reviewRecord(f, "Pick the other name", "2026-10-20T02:00:00Z");
  f.advance();
  await f.push.poll();
  assert.equal(f.sent.length, 0, "the user muted this kind");
  f.store.set("push-muted-kinds", []);
  reviewRecord(f, "Pick the other name", "2026-10-20T03:00:00Z");
  f.advance();
  await f.push.poll();
  assert.equal(f.sent.length, 1);
});

const askRef = {
  workId: "owner",
  rowId: "owner",
  environmentId: "regular",
  threadId: "worker",
  runId: "run",
};

test("a current worker needs-input report alerts once through needs-human, never as history, a duplicate or a stopped or held scope", async (t) => {
  const f = fixture(t);
  reportWorker(f.store, askRef, {
    kind: "needs-input",
    question: "Old question before subscribing?",
  });
  f.subscribe();
  await f.push.poll();
  assert.equal(f.sent.length, 0, "a report that existed at subscribe time is a baseline");
  reportWorker(f.store, askRef, { kind: "needs-input", question: "Drop the old table?" });
  f.advance();
  await Promise.all([f.push.poll(), f.push.poll()]);
  f.advance();
  await f.service().poll();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].body.body, "A worker is asking you something: Drop the old table?");
  assert.equal(
    f.sent[0].body.url,
    "/?pushThread=worker&pushEnvironment=regular&pushInstance=tot-instance",
  );
  assert.equal(f.store.db.prepare("SELECT kind FROM push_events").get()?.kind, "needs-human");

  // Not a second alert for the same native question, a delivered or finished report, a stop or a hold.
  const g = fixture(t);
  g.subscribe();
  g.questions([{}]);
  reportWorker(g.store, askRef, { kind: "needs-input", question: "Same thing, natively?" });
  g.advance();
  await g.push.poll();
  assert.deepEqual(
    g.sent.map((entry) => entry.body.body),
    ["Project work needs your input. Open Tot to respond."],
    "the native question alerts once; its callback adds no second alert",
  );
  const quiet = async (setup: (h: ReturnType<typeof fixture>) => void) => {
    const h = fixture(t);
    h.subscribe();
    reportWorker(h.store, askRef, { kind: "needs-input", question: "Quiet?" });
    setup(h);
    h.advance();
    await h.push.poll();
    assert.equal(h.sent.length, 0);
  };
  await quiet((h) => {
    const [report] = h.store.db
      .prepare("SELECT key,value FROM settings WHERE key GLOB 'worker-report:*'")
      .all();
    h.store.set(String(report.key), { ...JSON.parse(String(report.value)), phase: "delivered" });
  });
  await quiet((h) =>
    h.store.set("workers:owner", [{ ...h.store.get("workers:owner", [])[0], status: "completed" }]),
  );
  await quiet((h) => h.store.set("stop:owner", { requestedAt: "2026-10-20", completed: false }));
  await quiet((h) =>
    h.store.set("ordered-work", {
      version: 1,
      items: [{ id: "hold", workId: "owner", gate: "deferred", title: "Held" }],
    } as never),
  );

  // A device already showing Tot is told nothing.
  const focused = fixture(t);
  focused.subscribe("device", "browser:a");
  focused.push.focus("browser:a", { focused: true });
  reportWorker(focused.store, askRef, { kind: "needs-input", question: "Seen already?" });
  focused.advance();
  await focused.push.poll();
  assert.equal(focused.sent.length, 0);
});

test("notification target discovery skips provider history and rechecks exact worker ownership", (t) => {
  const f = fixture(t);
  const read = t.mock.method(f.store, "all");
  assert.equal(f.push.targets().length, 1);
  assert.equal(
    read.mock.calls.filter((call) => call.arguments[0] === "work").length,
    0,
    "notification checks must not materialize every historical prompt and activity",
  );
  f.store.set("stopped-run:run", { stopped: true });
  assert.equal(f.push.targets().length, 0, "a newly stopped run is removed immediately");
});
