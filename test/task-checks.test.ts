import test from "node:test";
import assert from "node:assert/strict";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { seedTaskEvidence } from "./fixtures/task-evidence.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { assertTaskEvidence } from "../src/task-evidence.ts";
import {
  TaskCheckVerifier,
  recordCheckedHandoff,
  type CheckProjection,
} from "../src/task-checks.ts";
import { saveHandoff } from "../src/worker-handoff.ts";

function fixture(t: test.TestContext) {
  const { store } = coordinatorFixture(t, T3ChatCoordinator);
  store.put("work", {
    id: "task",
    project_id: "project",
    coordinator_id: "tot",
    request: "Fix it",
    prompt: "",
    status: "waiting_for_workers",
    created_at: "2026-10-25",
    updated_at: "2026-10-25",
  });
  const worker = {
    environmentId: "regular",
    projectId: "project",
    threadId: "worker",
    runId: "run",
    status: "completed",
  };
  store.set("workers:task", [worker]);
  const seeded = seedTaskEvidence(store, "task", worker, null);
  const receipt = saveHandoff(
    store,
    { workId: "task", environmentId: "regular", threadId: "worker", runId: "run" },
    {
      summary: "Worker says it passed",
      changedFiles: [],
      checks: [{ command: "focused check", result: "passed" }],
      unfinished: [],
      proof: [],
    },
  );
  const item = {
    id: "check",
    type: "command_execution",
    threadId: "worker",
    runId: "run",
    input: "focused check",
    ordinal: 1,
    status: "completed",
    exitCode: 0,
    output: "PRIVATE OUTPUT",
  };
  const projection: CheckProjection = {
    thread: { id: "worker", projectId: "project" },
    runs: [{ id: "run", status: "completed" }],
    turnItems: [item],
  };
  return { store, receipt, projection, item, ...seeded };
}

test("worker labels cannot complete a task; exact native exit status supplies independent evidence", (t) => {
  const f = fixture(t);
  assert.throws(() => assertTaskEvidence(f.store, "task"), /independently verified/);
  const saved = recordCheckedHandoff(f.store, f.receipt, "project", f.projection);
  assert.equal(saved.phase, "verified");
  assert.doesNotThrow(() => assertTaskEvidence(f.store, "task"));
  assert.doesNotMatch(JSON.stringify(saved), /PRIVATE|focused check/);
  f.store.set("stop:task", { requestedAt: "2026-10-25" });
  assert.throws(() => assertTaskEvidence(f.store, "task"), /stop/);
});

test("saved native shell launchers verify the original command without accepting surrounding work", t => {
  const f = fixture(t);
  for (const input of ["/usr/bin/zsh -lc 'focused check'", '/bin/bash -c "focused check"']) {
    f.projection.turnItems = [{ ...f.item, input }];
    assert.equal(recordCheckedHandoff(f.store, f.receipt, "project", f.projection).phase, "verified");
  }
  for (const input of [
    "echo 'focused check'", "/tmp/bash -lc 'focused check'",
    "/bin/bash -lc 'echo focused check'", "/bin/bash -lc 'focused check; true'",
    "/bin/bash -lc 'focused check' && true", "/bin/bash -lc focused check",
  ]) {
    f.projection.turnItems = [{ ...f.item, input }];
    assert.equal(recordCheckedHandoff(f.store, f.receipt, "project", f.projection).phase, "unverified", input);
  }
  f.projection.turnItems = [{ ...f.item, input: "/bin/sh -c 'focused check'" },
    { ...f.item, id: "new-failure", ordinal: 2, input: "focused check", status: "failed", exitCode: 1 }];
  assert.equal(recordCheckedHandoff(f.store, f.receipt, "project", f.projection).checks[0].result, "failed");
});

test("an unavailable saved result is retried after a bounded delay without executing any command", async t => {
  const f = fixture(t);
  let reads = 0;
  const verifier = new TaskCheckVerifier(f.store, async () => {
    if (++reads === 1) throw Error("temporary read failure");
    return f.projection;
  });
  await verifier.verifyTask("task");
  await verifier.verifyTask("task");
  assert.equal(reads, 1);
  const key = `check-verification:${f.receipt.receiptId}` as const;
  f.store.set(key, { ...f.store.get(key)!, verifiedAt: new Date(Date.now() - 61000).toISOString() });
  await verifier.verifyTask("task");
  assert.equal(reads, 2);
  assert.equal((f.store.get(key) as any)?.phase, "verified");
});

for (const change of [
  { exitCode: 1 },
  { exitCode: undefined },
  { status: "running" },
  { outputIndicatesFailure: true },
  { threadId: "foreign" },
  { runId: "old-run" },
]) {
  test(`reported pass stays blocked with native evidence ${JSON.stringify(change)}`, (t) => {
    const f = fixture(t);
    recordCheckedHandoff(f.store, f.receipt, "project", {
      ...f.projection,
      turnItems: [{ ...f.item, ...change }],
    });
    assert.throws(() => assertTaskEvidence(f.store, "task"), /independently verified/);
  });
}

test("foreign projection identity, incomplete run and missing required commands cannot pass", (t) => {
  const f = fixture(t);
  for (const thread of [
    { id: "worker", projectId: "other" },
    { id: "other", projectId: "project" },
  ]) {
    recordCheckedHandoff(f.store, f.receipt, "project", { ...f.projection, thread });
    assert.throws(() => assertTaskEvidence(f.store, "task"), /independently verified/);
  }
  recordCheckedHandoff(f.store, f.receipt, "project", {
    ...f.projection,
    runs: [{ id: "run", status: "running" }],
  });
  assert.throws(() => assertTaskEvidence(f.store, "task"), /independently verified/);
  recordCheckedHandoff(f.store, f.receipt, "project", f.projection);
  f.store.set(f.key, {
    ...f.store.get(f.key)!,
    contract: {
      ...f.contract,
      requiredEvidence: { checks: "required", commands: ["another focused check"] },
    },
  });
  assert.throws(() => assertTaskEvidence(f.store, "task"), /required contract check/);
});

test("latest command result wins and an earlier item ID cannot cherry-pick a pass", (t) => {
  const f = fixture(t);
  f.projection.turnItems.push({ ...f.item, id: "later", ordinal: 2, exitCode: 1 });
  assert.equal(
    recordCheckedHandoff(f.store, f.receipt, "project", f.projection).checks[0].result,
    "failed",
  );
  const earlier = {
    ...f.receipt,
    handoff: {
      ...f.receipt.handoff,
      checks: [{ command: "focused check", result: "passed" as const, evidenceItemId: "check" }],
    },
  };
  assert.equal(
    recordCheckedHandoff(f.store, earlier, "project", f.projection).checks[0].result,
    "unverified",
  );
});

test("concurrent verification shares one read; terminal evidence is reused until the source grant changes", async (t) => {
  const f = fixture(t);
  let reads = 0;
  const verifier = new TaskCheckVerifier(f.store, async () => {
    reads++;
    return f.projection;
  });
  await Promise.all([verifier.verifyTask("task"), verifier.verifyTask("task")]);
  await verifier.verifyTask("task");
  assert.equal(reads, 1);
  f.store.set("worker-stream-auth", { grantId: "changed" } as never);
  await verifier.verifyTask("task");
  assert.equal(reads, 2);
});

test("missing pairing is retained without repeated reads; explicit reconciliation retries without lifting stops", async (t) => {
  const f = fixture(t);
  let reads = 0,
    unavailable = true;
  const verifier = new TaskCheckVerifier(f.store, async () => {
    reads++;
    if (unavailable) throw Error("read pairing missing");
    return f.projection;
  });
  await verifier.verifyTask("task");
  await verifier.verifyTask("task");
  assert.equal(reads, 1);
  assert.throws(() => assertTaskEvidence(f.store, "task"), /independently verified/);
  f.store.set("stop:task", { requestedAt: "2026-10-25" });
  unavailable = false;
  verifier.retryUnavailable();
  await verifier.verifyTask("task");
  assert.equal(reads, 2);
  assert.throws(() => assertTaskEvidence(f.store, "task"), /stop/);
});

test("an invalid projection is cached as a blocker until reconciliation rather than repeatedly read", async (t) => {
  const f = fixture(t);
  let reads = 0;
  const verifier = new TaskCheckVerifier(f.store, async () => {
    reads++;
    return { ...f.projection, thread: { id: "wrong", projectId: "project" } };
  });
  await verifier.verifyTask("task");
  await verifier.verifyTask("task");
  assert.equal(reads, 1);
  assert.throws(() => assertTaskEvidence(f.store, "task"), /independently verified/);
  verifier.retryUnavailable();
  await verifier.verifyTask("task");
  assert.equal(reads, 2);
});
