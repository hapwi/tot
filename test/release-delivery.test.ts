import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { T3 } from "../src/t3.ts";
import type { T3ToolName } from "../src/shared/t3-contracts.ts";
import { Store } from "../src/store.ts";
import { Engine } from "../src/engine.ts";
import { workerAssignments } from "../src/agents.ts";
import { finishQueuedWork } from "../src/queue.ts";
import { registerWorkerReference } from "../src/work-references.ts";
import { recordRelease, releaseEvents } from "../src/releases.ts";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-release-"));
  let store = new Store(dir);
  store.set("discovery", { projects: [{ id: "project", title: "Tot" }], providers: [] });
  store.put("coordinators", {
    id: "coordinator",
    project_id: "scratch",
    thread_id: "parent",
    title: "Tot",
    selection: "{}",
  });
  const work = {
    id: "ship-request",
    project_id: "__workspace__",
    coordinator_id: "coordinator",
    request: "Ship after UI",
    prompt: "",
    thread_id: "parent",
    run_id: "assessment",
    status: "completed",
    result: "Unfinished: release pending",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
  store.put("work", work);
  store.set("work-environment:ship-request", "env");
  store.set("queue", [{ workId: work.id, kind: "request", status: "completed" }]);
  store.set("worker-event:coordinator:ui:ui-run:completed", { sent: true });
  store.set("workers:ship-request", [
    {
      threadId: "ui",
      runId: "ui-run",
      status: "completed",
      projectId: "project",
      environmentId: "env",
    },
  ]);
  const calls: { name: T3ToolName; args: Record<string, unknown> }[] = [];
  let status = "running",
    sent = false,
    outcome = "",
    loseSend = false;
  const handoff = {
    itemId: "handoff",
    type: "dynamic_tool",
    runId: "followup",
    text: JSON.stringify({
      toolName: "functions.exec",
      output: {
        result: {
          toolName: "t3-code.t3_thread_send",
          output: { threadId: "release", runId: "release-run" },
        },
      },
    }),
  };
  const t3 = new T3({
    get get() {
      return store.get.bind(store);
    },
    set: (key, value) => store.set(key, value),
  });
  store.set("connection", { environmentId: "env" });
  t.mock.method(t3, "call", async (name: T3ToolName, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "t3_thread_send") {
      sent = true;
      if (loseSend) {
        loseSend = false;
        throw new Error("Accepted response lost");
      }
      return { runId: "delivery", status: "running", messageId: "delivered" };
    }
    if (name === "list_thread_pull_requests") return { pullRequests: [] };
    if (name === "t3_thread_wait")
      return { status: args.runId === "release-run" ? status : "completed" };
    if (name !== "t3_thread_read") throw new Error(name);
    if (args.threadId === "release")
      return {
        thread: {
          projectId: "project",
          title: "Ship",
          latestRunId: "unrelated-new-run",
          status: "running",
        },
        recentRuns: [
          {
            runId: "release-run",
            status,
            completedAt: status === "completed" ? "2026-01-02T00:00:00Z" : null,
          },
        ],
        items: [
          {
            itemId: "receipt",
            runId: "release-run",
            createdBy: "agent",
            type: "assistant_message",
            text: "Actual fixture release receipt.",
          },
        ],
      };
    if (args.threadId === "ui")
      return {
        thread: { projectId: "project", status: "completed" },
        recentRuns: [{ runId: "ui-run", status: "completed" }],
        items: [],
      };
    return {
      thread: { projectId: "scratch" },
      recentRuns: [
        { runId: "assessment", status: "completed" },
        { runId: "delivery", status: "completed" },
      ],
      items: args.itemId
        ? [handoff]
        : sent
          ? [
              {
                itemId: "result",
                runId: "delivery",
                createdBy: "agent",
                type: "assistant_message",
                text: outcome,
              },
            ]
          : [],
      hasMore: false,
    };
  });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    get store() {
      return store;
    },
    t3,
    calls,
    checkEvidence(workId = "ship-request") {
      for (const worker of store.get(`workers:${workId}`, []))
        seedTaskEvidence(store, workId, worker);
    },
    handoff,
    work,
    done() {
      status = "completed";
    },
    fail() {
      status = "failed";
    },
    lose() {
      loseSend = true;
    },
    answer(text: string) {
      outcome = text;
    },
    reopen() {
      store.close();
      store = new Store(dir);
    },
  };
}
const reference = {
  workId: "ship-request",
  coordinatorRunId: "followup",
  itemId: "handoff",
  threadId: "release",
  runId: "release-run",
};

test("one unscoped UI assessment cannot close an independent ship assignment", (t) => {
  const f = fixture(t);
  f.store.set("queue", [{ workId: "ship-request", kind: "request", status: "running" }]);
  f.store.set("assessment-scope:ship-request", ["ui-request", "ship-request"]);
  const text = '<tot-outcome status="completed">UI done</tot-outcome> Shipment unfinished.';
  finishQueuedWork(f.store, "ship-request", "completed", text);
  assert.equal(f.store.get("queue", [])[0].status, "blocked");
  finishQueuedWork(
    f.store,
    "ship-request",
    "completed",
    '<tot-outcome work-id="ui-request" status="completed">UI checked</tot-outcome><tot-outcome work-id="ship-request" status="failed">Push refused</tot-outcome>',
  );
  assert.equal(f.store.get("queue", [])[0].status, "failed");
  assert.equal(f.store.get("queue", [])[0].evidence, "Push refused");
});

test("only named server handoff envelopes establish references, never input or arbitrary thread objects", () => {
  const envelope = {
    toolName: "functions.exec",
    input: { threadId: "wrong" },
    output: {
      result: {
        toolName: "t3-code.t3_thread_send",
        output: { threadId: "release", runId: "exact" },
      },
    },
  };
  assert.deepEqual(workerAssignments([{ type: "dynamic_tool", text: JSON.stringify(envelope) }]), [
    { threadId: "release", runId: "exact" },
  ]);
  assert.deepEqual(
    workerAssignments([{ type: "user_message", text: JSON.stringify(envelope) }]),
    [],
  );
  assert.deepEqual(
    workerAssignments([
      {
        type: "dynamic_tool",
        text: JSON.stringify({
          toolName: "functions.exec",
          output: { threadId: "fake", runId: "fake" },
        }),
      },
    ]),
    [],
  );
});

test("a next-stage handoff in a completion followup restores exact ownership and proactively delivers once across restart and lost ack", async (t) => {
  const f = fixture(t);
  await registerWorkerReference(f.store, f.t3, reference);
  assert.equal(f.store.all("work")[0].status, "waiting_for_workers");
  assert.equal(f.store.get("queue", [])[0].status, "running");
  f.reopen();
  await registerWorkerReference(f.store, f.t3, reference);
  assert.equal(
    f.store
      .get("workers:ship-request", [])
      .filter((w: { threadId: string }) => w.threadId === "release").length,
    1,
  );
  let engine = new Engine(f.store, f.t3);
  engine.stopped = true;
  assert.equal(await engine.readWork(engine.work("ship-request")), "waiting_for_workers");
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_send").length, 0);
  f.done();
  f.lose();
  assert.equal(await engine.readWork(engine.work("ship-request")), "waiting_for_workers");
  assert.match(f.store.get("completion-intent:ship-request")?.error ?? "", /response lost/);
  const send = f.calls.find((c) => c.name === "t3_thread_send");
  assert.ok(send);
  const key = send.args.clientRequestId;
  f.reopen();
  engine = new Engine(f.store, f.t3);
  engine.stopped = true;
  await engine.readWork(engine.work("ship-request"));
  assert.equal(
    f.calls.filter((c) => c.name === "t3_thread_send").at(-1)?.args.clientRequestId,
    key,
  );
  assert.equal(engine.work("ship-request").run_id, "delivery");
  f.checkEvidence();
  f.answer(
    '<tot-outcome work-id="ship-request" status="completed">Remote commit verified</tot-outcome> Shipped 0.1.0.',
  );
  await engine.readWork(engine.work("ship-request"));
  assert.equal(f.store.get("queue", [])[0].status, "completed");
  assert.equal(f.store.all("messages").filter((m) => m.text === "Shipped 0.1.0.").length, 1);
  f.reopen();
  engine = new Engine(f.store, f.t3);
  await engine.readWork(engine.work("ship-request"));
  assert.equal(f.store.all("messages").filter((m) => m.text === "Shipped 0.1.0.").length, 1);
  assert.equal(
    f.store.get("workers:ship-request", []).find((w) => w.threadId === "release")?.runId,
    "release-run",
  );
});

test("handoff registration rejects wrong runs, projects, environment and stopped requests", async (t) => {
  const f = fixture(t);
  await assert.rejects(
    registerWorkerReference(f.store, f.t3, { ...reference, runId: "unrelated-new-run" }),
    /exact worker/,
  );
  f.store.set("discovery", { projects: [] });
  await assert.rejects(registerWorkerReference(f.store, f.t3, reference), /project scope/);
  f.store.set("discovery", { projects: [{ id: "project", title: "Tot" }], providers: [] });
  f.store.set("work-environment:ship-request", "other");
  await assert.rejects(registerWorkerReference(f.store, f.t3, reference), /environment/);
  f.store.set("work-environment:ship-request", "env");
  f.store.set("stop:ship-request", { completed: true });
  await assert.rejects(registerWorkerReference(f.store, f.t3, reference), /stopped/);
});

const receipt = {
  ...reference,
  itemId: "receipt",
  projectId: "project",
  repository: "hapwi/tot",
  commit: "6".repeat(40),
  version: "0.1.0",
  summary: "Tot is available.",
  changes: ["Mobile chat interaction fixes"],
  checks: ["Focused checks passed"],
};
const github = async (path: string | string[]) =>
  path.includes("/compare/")
    ? { status: "identical", merge_base_commit: { sha: receipt.commit } }
    : path.includes("/contents/")
      ? { content: Buffer.from('{"version":"0.1.0"}').toString("base64") }
      : { full_name: "hapwi/tot", default_branch: "main" };
test("real release receipts require terminal exact-run and remote branch/version evidence, persist and dedup", async (t) => {
  const f = fixture(t);
  await registerWorkerReference(f.store, f.t3, reference);
  await assert.rejects(
    recordRelease(f.store, f.t3, receipt, {
      readGithub: github,
      readRepository: async () => "https://github.com/hapwi/tot.git",
    }),
    /terminal/,
  );
  f.fail();
  await assert.rejects(
    recordRelease(f.store, f.t3, receipt, {
      readGithub: github,
      readRepository: async () => "https://github.com/hapwi/tot.git",
    }),
    /terminal/,
  );
  f.done();
  await assert.rejects(
    recordRelease(f.store, f.t3, receipt, {
      readRepository: async () => "https://github.com/hapwi/tot.git",
      readGithub: async () => ({
        full_name: "hapwi/tot",
        default_branch: "main",
        status: "behind",
      }),
    }),
    /not shipped/,
  );
  const event = await recordRelease(f.store, f.t3, receipt, {
    readGithub: github,
    readRepository: async () => "https://github.com/hapwi/tot.git",
  });
  assert.equal(event.status, "shipped");
  assert.equal(event.shippedAt, "2026-01-02T00:00:00Z");
  f.reopen();
  await recordRelease(f.store, f.t3, receipt, {
    readGithub: github,
    readRepository: async () => "https://github.com/hapwi/tot.git",
  });
  assert.equal(releaseEvents(f.store, "env").length, 1);
  assert.equal(releaseEvents(f.store, "other").length, 0);
  assert.equal(
    releaseEvents(f.store, "env")[0].commitUrl,
    `https://github.com/hapwi/tot/commit/${receipt.commit}`,
  );
  assert.equal(
    releaseEvents(f.store, "env")[0].verification,
    "github_default_branch_and_package_version",
  );
  assert.equal(releaseEvents(f.store, "env")[0].cleanup.status, "pending");
  assert.equal(releaseEvents(f.store, "env")[0].cleanup.required, true);
});

test("alpha receipts require the exact remote version and preserve historical stable receipts", async (t) => {
  const f = fixture(t);
  await registerWorkerReference(f.store, f.t3, reference);
  f.done();
  const options = {
    readGithub: github,
    readRepository: async () => "https://github.com/hapwi/tot.git",
  };
  const stable = await recordRelease(f.store, f.t3, receipt, options);
  const alpha = { ...receipt, commit: "7".repeat(40), version: "0.4.0-alpha.1" };
  await assert.rejects(
    recordRelease(f.store, f.t3, alpha, {
      ...options,
      readGithub: async (path) =>
        path.includes("/compare/")
          ? { status: "identical", merge_base_commit: { sha: alpha.commit } }
          : github(path),
    }),
    /version does not match/,
  );
  const alphaOptions = {
    ...options,
    readGithub: async (path: string | string[]) =>
      path.includes("/compare/")
        ? { status: "identical", merge_base_commit: { sha: alpha.commit } }
        : path.includes("/contents/")
          ? { content: Buffer.from('{"version":"0.4.0-alpha.1"}').toString("base64") }
          : github(path),
  };
  await recordRelease(f.store, f.t3, alpha, alphaOptions);
  f.reopen();
  await recordRelease(f.store, f.t3, alpha, alphaOptions);
  const events = releaseEvents(f.store, "env");
  assert.equal(events.length, 2);
  assert.equal(events.find((event) => event.id === stable.id)?.version, "0.1.0");
  assert.deepEqual(
    events.map((event) => event.version),
    ["0.1.0", "0.4.0-alpha.1"],
  );
});

test("a shared completion run leaves the ship work unfinished while independently completing UI", async (t) => {
  const f = fixture(t);
  f.store.put("work", {
    ...f.work,
    id: "ui-request",
    result: null,
    status: "running",
    run_id: "delivery",
  });
  f.store.put("work", { ...f.work, result: null, status: "running", run_id: "delivery" });
  f.store.set("queue", [
    { workId: "ui-request", kind: "request", status: "running" },
    { workId: "ship-request", kind: "request", status: "running" },
  ]);
  f.store.set("work-environment:ui-request", "env");
  f.store.set("workers:ui-request", f.store.get("workers:ship-request", []));
  f.checkEvidence("ui-request");
  f.answer(
    '<tot-outcome work-id="ui-request" status="completed">UI integrated</tot-outcome><tot-outcome work-id="ship-request" status="blocked">Release stage remains</tot-outcome> UI done; ship unfinished.',
  );
  await f.t3.call("t3_thread_send", { threadId: "parent", message: "Recorded fixture result" });
  const engine = new Engine(f.store, f.t3);
  engine.stopped = true;
  await engine.readWork(engine.work("ui-request"));
  await engine.readWork(engine.work("ship-request"));
  assert.equal(engine.work("ui-request").status, "completed");
  assert.equal(engine.work("ship-request").status, "blocked");
  assert.ok(
    JSON.parse(engine.context("__workspace__", [])).unfinished.some(
      (work: { id: string }) => work.id === "ship-request",
    ),
  );
  assert.equal(
    f.store.get("queue", []).find((item) => item.workId === "ship-request")?.status,
    "blocked",
  );
});

test("a release-stage assessment cannot complete before its verified durable receipt", async (t) => {
  const f = fixture(t);
  await registerWorkerReference(f.store, f.t3, { ...reference, stage: "release" });
  f.done();
  const outcome =
    '<tot-outcome work-id="ship-request" status="completed">Worker reports shipped</tot-outcome>';
  finishQueuedWork(f.store, "ship-request", "completed", outcome);
  assert.equal(f.store.get("queue", [])[0].status, "blocked");
  await recordRelease(f.store, f.t3, receipt, {
    readGithub: github,
    readRepository: async () => "https://github.com/hapwi/tot.git",
  });
  finishQueuedWork(f.store, "ship-request", "completed", outcome);
  assert.equal(f.store.get("queue", [])[0].status, "blocked");
  assert.match(f.store.get("queue", [])[0].evidence ?? "", /saved task contract/);
  f.checkEvidence();
  finishQueuedWork(f.store, "ship-request", "completed", outcome);
  assert.equal(f.store.get("queue", [])[0].status, "completed");
});

test("rejected shipment recording durably retains closeout without inventing a verified release", async (t) => {
  const f = fixture(t);
  await registerWorkerReference(f.store, f.t3, reference);
  f.done();
  await assert.rejects(
    recordRelease(f.store, f.t3, receipt, {
      readRepository: async () => "https://github.com/hapwi/tot.git",
      readGithub: async () => {
        throw new Error("Tracking unavailable");
      },
    }),
    /Tracking unavailable.*Closeout remains required/,
  );
  f.reopen();
  assert.equal(releaseEvents(f.store, "env").length, 0);
  const [closeout] = f.store.get("shipment-closeouts", []);
  assert.ok(closeout);
  assert.equal(closeout.delivery.status, "unverified");
  assert.equal(closeout.source.threadId, reference.threadId);
  assert.match(closeout.error!, /Tracking unavailable/);
  assert.equal(f.store.get(`shipment-cleanup:${closeout.delivery.id}`)?.required, true);
  await recordRelease(f.store, f.t3, receipt, {
    readRepository: async () => "https://github.com/hapwi/tot.git",
    readGithub: github,
  });
  assert.equal(f.store.get("shipment-closeouts", []).length, 1);
  assert.equal(releaseEvents(f.store, "env").length, 1);
});

test("a corrected verified receipt repairs tracking for the exact same accepted run", async (t) => {
  const { closeoutSubjects, verifiedCloseoutDelivery } =
    await import("../src/shipment-closeout.ts");
  const f = fixture(t);
  await registerWorkerReference(f.store, f.t3, reference);
  f.done();
  await assert.rejects(
    recordRelease(
      f.store,
      f.t3,
      { ...receipt, version: "incorrect" },
      { readRepository: async () => "https://github.com/hapwi/tot.git", readGithub: github },
    ),
    /version/,
  );
  const [failed] = f.store.get("shipment-closeouts", []);
  assert.equal(verifiedCloseoutDelivery(f.store, failed.delivery.id), false);
  await recordRelease(f.store, f.t3, receipt, {
    readRepository: async () => "https://github.com/hapwi/tot.git",
    readGithub: github,
  });
  assert.equal(verifiedCloseoutDelivery(f.store, failed.delivery.id), true);
  assert.equal(
    closeoutSubjects(f.store).find((item) => item.id === failed.delivery.id)?.version,
    receipt.version,
  );
  assert.ok(f.store.get(`shipment-cleanup:${failed.delivery.id}`)?.required);
  assert.equal(f.store.get("release-events", []).length, 1);
});
