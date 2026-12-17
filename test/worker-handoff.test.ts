import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import { WorkerGateway } from "../src/worker-gateway.ts";
import {
  mintWorkerCapability,
  revokeWorkerCapabilities,
  workerForCapability,
  workerReportingInstructions,
} from "../src/worker-capability.ts";
import { handoffState } from "../src/worker-handoff.ts";
import type { ProofFile } from "../src/proof-attachments.ts";

const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from("body")]);
function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-handoff-"));
  const store = new Store(join(directory, "state")),
    t3 = new T3(store);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("connection", { environmentId: "regular", endpoint: "http://127.0.0.1:3773" });
  store.set("discovery", {
    projects: [
      { id: "project", title: "Tot", workspaceRoot: join(directory, "root") },
      { id: "other", title: "Other", workspaceRoot: join(directory, "root2") },
    ],
  } as never);
  const at = "2026-10-20";
  const checkouts: Record<string, string> = {};
  for (const id of ["A", "B"]) {
    store.put("work", {
      id,
      project_id: "project",
      coordinator_id: "tot",
      request: `Do ${id}`,
      prompt: "",
      status: "waiting_for_workers",
      created_at: at,
      updated_at: at,
    });
    store.set(`work-worker-environment:${id}`, "regular");
    store.set(`workers:${id}`, [
      {
        environmentId: "regular",
        threadId: `thread-${id}`,
        runId: `run-${id}`,
        projectId: "project",
        status: "running",
      },
    ]);
    checkouts[id] = join(directory, `checkout-${id}`);
    mkdirSync(checkouts[id], { recursive: true });
    writeFileSync(join(checkouts[id], "shot.png"), PNG);
  }
  // Tot's own record that worker X accepted the brief carrying this capability, on this run.
  const accept = (
    id: string,
    scope: string,
    threadId = `thread-${id}`,
    runId = `run-${id}`,
    environmentId = "regular",
  ) => {
    const token = mintWorkerCapability(store, {
      workId: id,
      projectId: "project",
      environmentId,
      scope,
    });
    store.set(
      `native-mcp:${scope}` as never,
      {
        phase: "accepted",
        environmentId,
        source: null,
        tool: "t3_thread_launch",
        assignmentWorkId: id,
        workspaceStrategy: null,
        coordination: null,
        brief: { message: `Do the work.\n\nReport to Tot. capability ${token}` },
        createdAt: "2026-10-20",
        accepted: { threadId, runId },
      } as never,
    );
    const [worker] = store.get(`workers:${id}`, []);
    store.set(`workers:${id}`, [
      { ...worker, threadId, runId, environmentId, routingReceipt: `native-mcp:${scope}` },
    ]);
    store.set(`work-worker-environment:${id}`, environmentId);
    return token;
  };
  const capability = { A: accept("A", "brief-A"), B: accept("B", "brief-B") } as Record<
    "A" | "B",
    string
  >;
  const posts: { messageId: string; files: ProofFile[] }[] = [];
  t.mock.method(t3, "call", async (_name: string, input: { threadId: string }) => ({
    thread: {
      threadId: input.threadId,
      projectId: "project",
      worktreePath: checkouts[input.threadId.slice(-1)],
    },
    recentRuns: [{ runId: `run-${input.threadId.slice(-1)}` }],
    items: [],
  }));
  const gateway = new WorkerGateway(store, t3, directory, () => ({
    post: async (input) => void posts.push(input),
  }));
  const call = async (name: string, args: Record<string, unknown>) => {
    let payload = "";
    await gateway.handle(
      { headers: { host: "127.0.0.1:4317" }, method: "POST" } as never,
      { writeHead() {}, end: (value?: string) => (payload = value ?? "") } as never,
      { id: 1, method: "tools/call", params: { name, arguments: args } },
    );
    const { result } = JSON.parse(payload);
    return result.isError
      ? { error: String(result.content[0].text) }
      : { ok: result.structuredContent };
  };
  return { store, t3, capability, accept, gateway, call, posts, checkouts, directory };
}
const report = (
  f: ReturnType<typeof fixture>,
  who: "A" | "B",
  extra: Record<string, unknown> = {},
) =>
  f.call("tot_report", {
    capability: f.capability[who],
    threadId: `thread-${who}`,
    summary: "Compacted the send button.",
    changedFiles: ["native-viewers/src/a.tsx"],
    checks: [{ command: "node --test", result: "passed" }],
    unfinished: [],
    ...extra,
  });

test("a worker's capability acts only as its own assignment's worker, never as another worker", async (t) => {
  const f = fixture(t);
  assert.ok((await report(f, "A")).ok);
  assert.ok((await report(f, "B")).ok);
  const crossed = await f.call("tot_report", {
    capability: f.capability.A,
    threadId: "thread-B",
    summary: "I am B.",
  });
  assert.match(crossed.error!, /not this assignment's accepted worker/);
  const shot = join(f.checkouts.B, "shot.png");
  const proofAsB = await f.call("tot_proof", {
    capability: f.capability.A,
    threadId: "thread-B",
    paths: [shot],
  });
  assert.match(proofAsB.error!, /not this assignment's accepted worker/);
  assert.equal(f.posts.length, 0, "nothing was shown for a thread the capability does not own");
  assert.match(
    (
      await f.call("tot_report", {
        capability: "totcap_" + "x".repeat(43),
        threadId: "thread-A",
        summary: "x",
      })
    ).error!,
    /not issued or has been revoked/,
  );
  assert.match(
    (await f.call("tot_report", { threadId: "thread-A", summary: "x" })).error!,
    /name your capability/,
  );
  assert.notEqual(f.capability.A, f.capability.B);
  const mint = (scope: string) =>
    mintWorkerCapability(f.store, {
      workId: "A",
      projectId: "project",
      environmentId: "regular",
      scope,
    });
  assert.equal(
    mint("brief-A"),
    f.capability.A,
    "preparing the same brief again gives the same capability",
  );
  assert.notEqual(mint("a-later-brief"), f.capability.A, "a later brief gets its own");
});

test("a stop, a replaced thread, finished or moved scope, another environment or a revocation end the capability", async (t) => {
  const f = fixture(t);
  const use = () => workerForCapability(f.store, "regular", f.capability.A, "thread-A");
  const original = f.store.get("workers:A", [])[0];
  assert.equal(use().workId, "A");
  assert.throws(
    () => workerForCapability(f.store, "elsewhere", f.capability.A, "thread-A"),
    /another T3 environment/,
  );
  f.store.set("stopped-run:run-A", true);
  assert.throws(use, /that run was stopped/);
  f.store.set("stopped-run:run-A", null);
  f.store.set("workers:A", [{ ...f.store.get("workers:A", [])[0], status: "completed" }]);
  assert.throws(use, /not running/);
  f.store.set("workers:A", [original]);
  f.store.set("workers:A", [{ ...original, threadId: "replacement" }]);
  assert.throws(use, /not this assignment's accepted worker/);
  f.store.set("workers:A", [{ ...original, projectId: "other" }]);
  assert.throws(
    use,
    /not this assignment's accepted worker/,
    "a worker in another project is not it",
  );
  f.store.set("workers:A", [original]);
  assert.equal(use().workId, "A");
  f.store.set("goal:A", { projectId: "other" } as never);
  assert.throws(use, /project changed/);
  f.store.set("goal:A", null);
  f.store.set("task-lifecycle:A", { status: "done" } as never);
  assert.throws(use, /task is finished/);
  f.store.set("task-lifecycle:A", null);
  f.store.set("stop:A", { requestedAt: "2026-10-20", completed: true });
  assert.throws(use, /task was stopped/);
  f.store.set("stop:A", null);
  revokeWorkerCapabilities(f.store, "A");
  assert.throws(use, /not issued or has been revoked/);
  assert.notEqual(
    mintWorkerCapability(f.store, {
      workId: "A",
      projectId: "project",
      environmentId: "regular",
      scope: "brief-A",
    }),
    f.capability.A,
    "the next brief gets a fresh capability",
  );
  assert.equal(workerForCapability(f.store, "regular", f.capability.B, "thread-B").workId, "B");
});

test("a handoff gets one durable receipt, repeats return it, and it is only ready until native terminal status confirms", async (t) => {
  const f = fixture(t);
  const first = (await report(f, "A")).ok as { receiptId: string; state: string; savedAt: string };
  assert.equal(first.state, "handoff-ready");
  const again = (await report(f, "A")).ok as typeof first;
  assert.deepEqual([again.receiptId, again.savedAt], [first.receiptId, first.savedAt]);
  const reopened = new Store(join(f.directory, "state"));
  t.after(() => reopened.close());
  assert.equal(
    reopened.get(`worker-handoff:${first.receiptId}`)?.handoff.summary,
    "Compacted the send button.",
  );
  const changed = (await report(f, "A", { summary: "A different handoff." })).ok as typeof first;
  assert.notEqual(
    changed.receiptId,
    first.receiptId,
    "new content is a new receipt; the earlier one stays",
  );
  assert.ok(reopened.get(`worker-handoff:${first.receiptId}`));
  // It saves a handoff and nothing else.
  assert.equal(f.store.all("work", "id=?", "A")[0].status, "waiting_for_workers");
  assert.equal(f.store.get("provider-outcome:A"), null);
  assert.equal(f.store.get("task-lifecycle:A"), null);
  const receipt = reopened.get(`worker-handoff:${first.receiptId}`)!;
  assert.equal(handoffState(reopened, receipt), "handoff-ready");
  reopened.set("worker-report:native", {
    key: "k",
    phase: "pending",
    event: {
      workId: "A",
      environmentId: "regular",
      threadId: "thread-A",
      runId: "run-A",
      update: { kind: "completed" },
    },
  } as never);
  assert.equal(handoffState(reopened, receipt), "confirmed-by-native-terminal");
  reopened.set("worker-report:native", {
    ...reopened.get("worker-report:native")!,
    fact: { phase: "visible" },
  } as never);
  assert.equal(handoffState(reopened, receipt), "delivered");
});

test("a handoff is bounded plain text, and proof it cites must be proof already shown for this task", async (t) => {
  const f = fixture(t);
  assert.match((await report(f, "A", { summary: "" })).error!, /summary/i);
  // Free text is tidied rather than refused, so a long or multi-line report still reaches Tot.
  assert.ok((await report(f, "A", { changedFiles: ["a\nb"] })).ok);
  assert.ok((await report(f, "A", { summary: "x".repeat(5000) })).ok);
  assert.match(
    (await report(f, "A", { checks: [{ command: "x", result: "great" }] })).error!,
    /passed, failed or not-run/,
  );
  assert.match((await report(f, "A", { proof: ["tot-proof:nope"] })).error!, /already showed/);
  const shown = await f.call("tot_proof", {
    capability: f.capability.A,
    threadId: "thread-A",
    paths: [join(f.checkouts.A, "shot.png")],
  });
  const proofId = (shown.ok as { posted: string }).posted;
  assert.ok((await report(f, "A", { proof: [proofId] })).ok);
  assert.match(
    (await report(f, "B", { proof: [proofId] })).error!,
    /already showed/,
    "worker B cannot cite worker A's proof",
  );
});

test("the worker endpoint is local, offers only its three tools and records that a worker host reached it", async (t) => {
  const f = fixture(t);
  let status = 0;
  const res = { writeHead: (code: number) => (status = code), end() {} };
  await f.gateway.handle(
    { headers: { host: "tot.example.com" }, method: "POST" } as never,
    res as never,
    { id: 1, method: "tools/list" },
  );
  assert.equal(status, 403);
  await f.gateway.handle(
    {
      headers: { host: "127.0.0.1:4317", origin: "https://tot.example.com" },
      method: "POST",
    } as never,
    res as never,
    { id: 1, method: "tools/list" },
  );
  assert.equal(status, 403);
  assert.equal(f.store.get("worker-gateway-seen"), null);
  let payload = "";
  await f.gateway.handle(
    { headers: { host: "localhost:4317" }, method: "POST" } as never,
    { writeHead() {}, end: (value?: string) => (payload = value ?? "") } as never,
    { id: 2, method: "tools/list" },
  );
  assert.deepEqual(
    JSON.parse(payload).result.tools.map((tool: { name: string }) => tool.name),
    ["tot_report", "tot_proof", "tot_routine"],
  );
  assert.ok(f.store.get("worker-gateway-seen")?.at);
  assert.match(
    (await f.call("tot_other", { capability: f.capability.A, threadId: "thread-A" })).error!,
    /only tot_report, tot_proof and tot_routine/,
  );
});

test("an old worker credential cannot report or show proof as its replacement, a later brief's worker, or a natively resumed run", async (t) => {
  const f = fixture(t);
  const old = f.capability.A;
  const shot = join(f.checkouts.A, "shot.png");
  const as = (token: string, threadId = "thread-A") => ({
    report: () =>
      f.call("tot_report", { capability: token, threadId, kind: "progress", summary: "Working." }),
    proof: () => f.call("tot_proof", { capability: token, threadId, paths: [shot] }),
  });
  const refused = async (token: string, threadId?: string) => {
    const { report, proof } = as(token, threadId);
    for (const result of [await report(), await proof()])
      assert.match(result.error!, /earlier brief or run|not this assignment's accepted worker/);
  };
  assert.ok((await as(old).report()).ok, "the worker that accepted this brief can report");

  // Native auto-resume starts a new run on the same thread with no new brief: no fresh capability.
  const record = f.store.get("workers:A", [])[0];
  f.store.set("workers:A", [{ ...record, runId: "run-A-resumed", previousRunId: "run-A" }]);
  await refused(old);
  f.store.set("workers:A", [record]);
  assert.ok((await as(old).report()).ok);

  // A later brief to the same thread (even the same run) is a different caller with its own capability.
  const later = f.accept("A", "later-brief", "thread-A", "run-A");
  await refused(old);
  assert.ok((await as(later).report()).ok);

  // A replacement worker on another thread: the old credential names no thread that is hers.
  const replacement = f.accept("A", "replacement-brief", "thread-A2", "run-A2");
  await refused(old, "thread-A2");
  await refused(later, "thread-A2");
  await refused(old, "thread-A");
  assert.ok((await as(replacement, "thread-A2").report()).ok);
  assert.equal(f.posts.length, 0, "no proof was shown for any stale caller");
  assert.equal(f.store.get("workers:A", [])[0].threadId, "thread-A2");
});

test("a credential is only a description channel: it never completes a task, answers a request or lifts a hold", async (t) => {
  const f = fixture(t);
  f.store.set("ordered-work", {
    version: 1,
    items: [{ id: "hold", workId: "A", gate: "deferred", title: "Held" }],
  } as never);
  const before = JSON.stringify([f.store.all("work", "id=?", "A"), f.store.get("ordered-work")]);
  const ask = await f.call("tot_report", {
    capability: f.capability.A,
    threadId: "thread-A",
    kind: "needs-input",
    question: "Approve the destructive migration?",
  });
  assert.ok(ask.ok);
  await f.call("tot_report", {
    capability: f.capability.A,
    threadId: "thread-A",
    summary: "Done.",
  });
  assert.equal(
    JSON.stringify([f.store.all("work", "id=?", "A"), f.store.get("ordered-work")]),
    before,
    "status, outcome and holds are untouched",
  );
  assert.equal(f.store.get("provider-outcome:A"), null);
  assert.equal(f.store.get("stop:A"), null);
  assert.equal(
    f.store.get("pending-input-records"),
    null,
    "no native request was created or answered",
  );
});

test("the local HTTP route runs the same operation, and refuses non-local callers and stale credentials", async (t) => {
  const f = fixture(t);
  const post = async (body: Record<string, unknown>, headers: Record<string, string> = {}) => {
    let status = 0,
      payload = "";
    await f.gateway.report(
      { headers: { host: "127.0.0.1:4317", ...headers }, method: "POST" } as never,
      {
        writeHead: (code: number) => (status = code),
        end: (value?: string) => (payload = value ?? ""),
      } as never,
      body,
    );
    return { status, body: JSON.parse(payload) };
  };
  const report = {
    capability: f.capability.A,
    threadId: "thread-A",
    kind: "progress",
    summary: "Halfway.",
  };
  const first = await post(report);
  assert.equal(first.status, 200);
  assert.deepEqual(
    (await post(report)).body.receiptId,
    first.body.receiptId,
    "the same report, the same receipt",
  );
  assert.equal((await post({ ...report, threadId: "thread-B" })).status, 422);
  assert.equal((await post(report, { origin: "https://evil.example" })).status, 403);
  assert.equal((await post(report, { host: "tot.example.com" })).status, 403);
});

test("a damaged capability copy is refused with a correction, and the exact capability then hands off", async (t) => {
  const f = fixture(t);
  const post = async (body: Record<string, unknown>) => {
    let status = 0,
      payload = "";
    await f.gateway.report(
      { headers: { host: "127.0.0.1:4317" }, method: "POST" } as never,
      {
        writeHead: (code: number) => (status = code),
        end: (value?: string) => (payload = value ?? ""),
      } as never,
      body,
    );
    return { status, body: JSON.parse(payload) };
  };
  const handoff = {
    kind: "handoff-ready",
    summary: "Restored the icon; pairing stays untested.",
    changedFiles: ["src/backend.cpp"],
    checks: [{ command: "bin/test", result: "passed", note: "Exit 0." }],
    unfinished: ["Pairing and playback are untested."],
    proof: [],
  };
  // A worker that retyped its capability kept the first characters and lost the rest.
  const damaged = `${f.capability.A.slice(0, 35)}X8`;
  const refused = await post({ ...handoff, capability: damaged });
  assert.equal(refused.status, 422);
  assert.match(refused.body.error, /not a complete capability/);
  assert.match(refused.body.error, /followed by 43 .*this one has 30/);
  assert.match(refused.body.error, /send the same report again/);
  const handoffs = () =>
    f.store.db.prepare("SELECT value FROM settings WHERE key GLOB 'worker-handoff:*'").all() as {
      value: string;
    }[];
  assert.equal(handoffs().length, 0, "nothing saved");
  const wrong = await post({ ...handoff, capability: `${f.capability.A.slice(0, -1)}_` });
  assert.equal(wrong.status, 422);
  assert.match(wrong.body.error, /not issued or has been revoked\. Compare it/);
  const accepted = await post({ ...handoff, capability: f.capability.A });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.kind, "handoff-ready");
  const [saved] = handoffs();
  const receipt = JSON.parse(saved.value);
  assert.equal(receipt.threadId, "thread-A", "the accepted worker, resolved from its capability");
  assert.equal(receipt.runId, "run-A");
  assert.deepEqual(receipt.handoff.checks, handoff.checks);
  assert.deepEqual(receipt.handoff.unfinished, handoff.unfinished);
});

test("configured worker computers can report, while project scope and host-only file proof remain enforced", async (t) => {
  const f = fixture(t);
  const slot = "env-abcdefghij";
  f.store.set("environment-registry", {
    version: 1,
    remotes: [
      { slot, label: "Mac", endpoint: "https://mac.tail.ts.net", enabled: true, addedAt: 1 },
    ],
  });
  f.store.set(`connection:${slot}`, { environmentId: "mac" } as never);
  f.store.set(`discovery:${slot}`, {
    projects: [{ id: "project", workspaceRoot: "/Users/me/project" }],
  } as never);
  f.capability.B = f.accept("B", "remote-brief", "thread-B", "run-B", "mac");
  assert.ok((await report(f, "B")).ok);
  const proof = await f.call("tot_proof", {
    capability: f.capability.B,
    threadId: "thread-B",
    paths: [join(f.checkouts.B, "shot.png")],
  });
  assert.match(proof.error!, /another computer is unavailable/);
  assert.equal(f.posts.length, 0);
  // An identically named project on the primary computer cannot authorize this removed project.
  f.store.set(`discovery:${slot}`, { projects: [] } as never);
  assert.match((await report(f, "B")).error!, /project is no longer authorized/);
});

test("capability-only reporting resolves its accepted run without a thread-list lookup", async (t) => {
  const f = fixture(t);
  const ref = workerForCapability(f.store, "regular", f.capability.A);
  assert.equal(ref.worker.threadId, "thread-A");
  assert.equal(ref.worker.runId, "run-A");
  const receipt = await f.call("tot_report", {
    capability: f.capability.A,
    kind: "progress",
    summary: "Working.",
  });
  assert.ok(receipt.ok);
  assert.match(
    (
      await f.call("tot_report", {
        capability: f.capability.A,
        threadId: "thread-B",
        kind: "progress",
        summary: "Working.",
      })
    ).error!,
    /not this assignment/,
  );
  const proof = await f.call("tot_proof", {
    capability: f.capability.A,
    paths: [join(f.checkouts.A, "shot.png")],
  });
  assert.ok(proof.ok);
  assert.equal(f.posts.length, 1);
});

test("capability-only resolution rejects stopped, replaced and unaccepted resumed runs", (t) => {
  const f = fixture(t);
  const original = f.store.get("workers:A", [])[0];
  for (const changed of [
    { ...original, status: "completed" },
    { ...original, threadId: "replacement" },
    { ...original, runId: "new-run", previousRunId: original.runId },
  ]) {
    f.store.set("workers:A", [changed] as never);
    assert.throws(
      () => workerForCapability(f.store, "regular", f.capability.A),
      /no unique accepted live worker/,
    );
  }
  f.store.set("workers:A", [original]);
  f.store.set("stopped-run:run-A", true);
  assert.throws(
    () => workerForCapability(f.store, "regular", f.capability.A),
    /no unique accepted live worker/,
  );
});

test("reporting instructions keep internal thread discovery away from the user", () => {
  const text = workerReportingInstructions("test-capability", {
    mcp: true,
    url: "http://127.0.0.1:1/report",
  });
  assert.match(text, /Omit threadId unless it was supplied/);
  assert.ok(text.includes("test-capability"));
  assert.doesNotMatch(text, /t3_thread_list/);
  assert.match(text, /HTTP 422 with JSON \{"error"\}.*curl -f or --fail hides it/);
  assert.match(text, /correct the named error once/);
});

test("reporting follows verified update and explicit Play receipts while unrelated later runs remain refused", async (t) => {
  const f = fixture(t),
    owner = f.store.get("workers:A", [])[0];
  const { adoptRestartedRun } = await import("../src/chat/restart-ownership.ts");
  adoptRestartedRun(f.store, "regular", {
    id: "updated-A",
    threadId: "thread-A",
    userMessageId: "message:restart-continuation:run-A",
    restartContinuationOfRunId: "run-A",
    status: "running",
  } as never);
  assert.equal(
    workerForCapability(f.store, "regular", f.capability.A, "thread-A").worker.runId,
    "updated-A",
  );
  f.store.set("workers:A", [{ ...f.store.get("workers:A", [])[0], runId: "played-A" }]);
  assert.throws(
    () => workerForCapability(f.store, "regular", f.capability.A, "thread-A"),
    /earlier brief/,
  );
  f.store.set("resume-run:updated-A", {
    environmentId: "regular",
    threadId: "thread-A",
    runId: "updated-A",
    clientRequestId: "resume",
    accepted: { threadId: "thread-A", runId: "played-A" },
  } as never);
  assert.equal(
    workerForCapability(f.store, "regular", f.capability.A, "thread-A").worker.runId,
    "played-A",
  );
  adoptRestartedRun(f.store, "regular", {
    id: "updated-again",
    threadId: "thread-A",
    userMessageId: "message:restart-continuation:played-A",
    restartContinuationOfRunId: "played-A",
    status: "running",
  } as never);
  assert.equal(
    workerForCapability(f.store, "regular", f.capability.A, "thread-A").worker.runId,
    "updated-again",
  );
  f.store.set("stop:A", { completed: true } as never);
  assert.throws(
    () => workerForCapability(f.store, "regular", f.capability.A, "thread-A"),
    /stopped/,
  );
  assert.equal(owner.runId, "run-A");
});

test("a worker manages its own project's routines only with the user's words from its assignment", async (t) => {
  const f = fixture(t);
  const { RoutineScheduler } = await import("../src/routines.ts");
  const scheduler = new RoutineScheduler(f.store, {
    ready: () => false,
    start: async () => {},
    inspect: () => ({ status: "pending", error: null }),
  });
  const target = (projectId: string) => ({
    projectId,
    title: projectId,
    environmentId: "regular",
    workspaceRoot: join(f.directory, projectId),
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
  });
  scheduler.liveProjectTarget = async (id) => target(id);
  f.gateway.routines = scheduler;
  f.store.put("work", {
    ...f.store.all("work", "id=?", "A")[0],
    request: "Run the nightly tests every day at 2am, and pause it over the holidays.",
  });
  const other = (await scheduler.prepareCommand(
    {
      action: "create",
      clientRequestId: "other",
      title: "Other project job",
      prompt: "Lint",
      timeZone: "America/Phoenix",
      schedule: { type: "fixed_time", timeOfDay: "03:00" },
      projectId: "other",
    },
    "A", // Sharing the originating work ID does not make this the worker's routine.
  ))() as { id: string };
  const base = { capability: f.capability.A, threadId: "thread-A" };
  const created = await f.call("tot_routine", {
    ...base,
    action: "create",
    clientRequestId: "nightly",
    evidence: "Run the nightly tests every day at 2am",
    title: "Nightly tests",
    prompt: "Run the test suite and report failures.",
    timeZone: "America/Phoenix",
    schedule: { type: "fixed_time", timeOfDay: "02:00" },
  });
  assert.equal(created.error, undefined);
  const id = (created.ok as { id: string; projectId: string }).id;
  assert.equal((created.ok as { projectId: string }).projectId, "project");

  const listed = await f.call("tot_routine", { ...base, action: "list" });
  assert.deepEqual(
    (listed.ok as { routines: { id: string }[] }).routines.map((routine) => routine.id),
    [id],
  );
  const updated = await f.call("tot_routine", {
    ...base,
    action: "update",
    id,
    evidence: "every day at 2am",
    schedule: { type: "fixed_time", timeOfDay: "02:30" },
  });
  assert.equal(updated.error, undefined);
  assert.deepEqual((updated.ok as { schedule: unknown }).schedule, {
    type: "fixed_time",
    timeOfDay: "02:30",
  });
  const paused = await f.call("tot_routine", {
    ...base,
    action: "pause",
    id,
    evidence: "pause it over the holidays",
  });
  assert.equal((paused.ok as { enabled: boolean }).enabled, false);

  // No user words, invented words, another project's routine, or moving the routine all refuse.
  assert.match(
    (await f.call("tot_routine", { ...base, action: "resume", id })).error!,
    /need evidence/,
  );
  assert.match(
    (await f.call("tot_routine", { ...base, action: "resume", id, evidence: "resume it now" }))
      .error!,
    /need evidence/,
  );
  assert.match(
    (await f.call("tot_routine", { ...base, action: "delete", id: other.id, evidence: "pause it" }))
      .error!,
    /belongs to Tot, a persona or another project/,
  );
  assert.match(
    (
      await f.call("tot_routine", {
        ...base,
        action: "update",
        id,
        evidence: "pause it",
        actAs: "fantasy",
      })
    ).error!,
    /Unsupported routine fields: actAs/,
  );
  // Another assignment's capability cannot reach this routine through its own project scope rules.
  f.store.put("work", {
    ...f.store.all("work", "id=?", "B")[0],
    request: "Delete the nightly tests.",
  });
  const fromB = await f.call("tot_routine", {
    capability: f.capability.B,
    threadId: "thread-B",
    action: "delete",
    id,
    evidence: "Delete the nightly tests.",
  });
  // B works in the same project, so the project's routine is in scope with B's own user words.
  assert.equal((fromB.ok as { deleted: boolean }).deleted, true);

  scheduler.liveProjectTarget = async (projectId) => {
    f.store.set("stop:A", true);
    return target(projectId);
  };
  const stopped = await f.call("tot_routine", {
    ...base,
    action: "create",
    clientRequestId: "stop-during-lookup",
    evidence: "Run the nightly tests every day at 2am",
    title: "Nightly tests",
    prompt: "Report failures.",
    timeZone: "America/Phoenix",
    schedule: { type: "fixed_time", timeOfDay: "02:00" },
  });
  assert.match(stopped.error!, /stopped/);
  assert.deepEqual(scheduler.list().map(({ id }) => id), [other.id]);
});
