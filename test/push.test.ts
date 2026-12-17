import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, generateKeyPairSync } from "node:crypto";
import { reportWorker } from "../src/worker-reporting.ts";
import type { PendingInputConnections } from "../src/pending-input.ts";
import type { PairedDevice } from "../src/shared/pairing.ts";
import type { Pairing } from "../src/pairing.ts";
import { T3 } from "../src/t3.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import { Store } from "../src/store.ts";
import { PushNotifications } from "../src/push.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-push-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const credentials = join(directory, "apple.json");
  writeFileSync(credentials, JSON.stringify({
    keyId: "TESTKEY123",
    teamId: "TESTTEAM12",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
  }));
  let clock = Date.now(),
    status = "running",
    environment = "regular",
    project = "project",
    pendingCount = 0,
    requests: ReturnType<PendingInputConnections["view"]> = [];
  const sent: {
      token: string;
      payload: {
        aps: { alert: { body: string; title: string } };
        tot: { instanceId: string; environmentId: string; threadId: string; kind: string; workId?: string };
      };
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
  const service = (configured = true) =>
    new PushNotifications(store, worker, pending, pairing, {
      env: configured ? { TOT_APNS_CREDENTIALS_FILE: credentials } : { TOT_PUSH_ENABLED: "1" },
      send: async (token, payload) => {
        sent.push({ token, payload: JSON.parse(payload) });
        return 200;
      },
      now: () => clock,
    });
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
  const subscribe = (id = "phone") => {
    devices.push({ deviceId: id, revokedAt: null, expiresAt: clock + 3600000 } as PairedDevice);
    const token = createHash("sha256").update(id).digest("hex");
    push.native.register(id, { token });
  };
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
  assert.equal(f.sent[0].payload.aps.alert.body, "Project work finished. Open Tot to review the result.");
  assert.equal(f.sent[0].payload.tot.threadId, "worker");
  assert.equal(f.sent[0].payload.tot.environmentId, "regular");
  assert.equal(f.sent[0].payload.tot.instanceId, "tot-instance");
  assert.equal(f.calls[0].tool, "t3_thread_read");
  assert.equal(f.store.db.prepare("SELECT state FROM native_push_deliveries").get()?.state, "accepted");
  f.subscribe("new-phone");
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
  assert.equal(f.sent[0].payload.aps.alert.body, "Project work stopped with an error. Open Tot to review it.");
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
    f.sent.map((row) => row.payload.aps.alert.body),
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

test("saved browser subscriptions and deliveries stay untouched and cannot activate push", async (t) => {
  const f = fixture(t);
  f.store.db.exec(`CREATE TABLE push_subscriptions (id TEXT PRIMARY KEY, subscription TEXT NOT NULL);
    INSERT INTO push_subscriptions VALUES ('old', 'legacy subscription');
    CREATE TABLE push_deliveries (event_id TEXT, state TEXT);
    INSERT INTO push_deliveries VALUES ('past', 'sending');`);
  f.status("completed");
  f.advance();
  await f.service(false).poll();

  assert.equal(f.calls.length, 0);
  assert.equal(f.sent.length, 0);
  assert.equal(f.store.db.prepare("SELECT subscription FROM push_subscriptions").get()?.subscription, "legacy subscription");
  assert.equal(f.store.db.prepare("SELECT state FROM push_deliveries").get()?.state, "sending");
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
  for (const event of f.push.taskEvents()) f.store.set(`push-task-seen:${event.id}`, true);
  f.subscribe();
  await f.push.poll();
  assert.equal(f.sent.length, 0, "an already observed wait is not replayed");
  f.store.set("task-budget-wait:owner", waitRecord({ at: "2026-10-22T10:00:00.000Z" }) as never);
  f.advance();
  await Promise.all([f.push.poll(), f.push.poll()]);
  f.advance();
  await f.service().poll();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].payload.tot.kind, "budget-wait");
  assert.equal(f.sent[0].payload.tot.workId, "owner");
  assert.match(f.sent[0].payload.aps.alert.body, /paused for a usage limit/);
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
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1].payload.tot.kind, "budget-wait");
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
  assert.deepEqual(f.sent.map((entry) => entry.payload.tot.kind).sort(), ["needs-human", "pr-ready"]);
  const pr = f.sent.find((entry) => entry.payload.tot.kind === "pr-ready");
  assert.equal(pr?.payload.aps.alert.title, "Compact the send button");
  assert.match(pr?.payload.aps.alert.body ?? "", /ready for your review/);
  assert.ok(!JSON.stringify(f.sent).includes("Check the send button on the iPhone"));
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
  f.subscribe();
  f.push.native.focus("phone", true);
  reviewRecord(f, "Pick the release name", "2026-10-20T01:00:00Z", "decision");
  f.advance();
  await f.push.poll();
  assert.equal(f.sent.length, 0);
  assert.equal(f.store.db.prepare("SELECT state FROM native_push_deliveries").get()?.state, "focused");
  f.advance();
  f.advance();
  f.advance();
  await f.push.poll();
  assert.equal(f.sent.length, 0, "the focused event is settled, not queued for later");
  f.push.native.focus("phone", false);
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
  for (const event of f.push.taskEvents()) f.store.set(`push-task-seen:${event.id}`, true);
  f.subscribe();
  await f.push.poll();
  assert.equal(f.sent.length, 0, "an already observed report is not replayed");
  reportWorker(f.store, askRef, { kind: "needs-input", question: "Drop the old table?" });
  f.advance();
  await Promise.all([f.push.poll(), f.push.poll()]);
  f.advance();
  await f.service().poll();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].payload.tot.kind, "needs-human");
  assert.ok(!JSON.stringify(f.sent).includes("Drop the old table?"));
  assert.equal(f.sent[0].payload.tot.threadId, "worker");
  assert.equal(f.sent[0].payload.tot.environmentId, "regular");
  assert.equal(f.sent[0].payload.tot.instanceId, "tot-instance");
  assert.equal(f.store.db.prepare("SELECT kind FROM push_events").get()?.kind, "needs-human");

  // Not a second alert for the same native question, a delivered or finished report, a stop or a hold.
  const g = fixture(t);
  g.subscribe();
  g.questions([{}]);
  reportWorker(g.store, askRef, { kind: "needs-input", question: "Same thing, natively?" });
  g.advance();
  await g.push.poll();
  assert.deepEqual(
    g.sent.map((entry) => entry.payload.aps.alert.body),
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
  focused.subscribe();
  focused.push.native.focus("phone", true);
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
