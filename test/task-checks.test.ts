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

test("saved native shell launchers verify the original command without accepting surrounding work", (t) => {
  const f = fixture(t);
  for (const input of ["/usr/bin/zsh -lc 'focused check'", '/bin/bash -c "focused check"']) {
    f.projection.turnItems = [{ ...f.item, input }];
    assert.equal(
      recordCheckedHandoff(f.store, f.receipt, "project", f.projection).phase,
      "verified",
    );
  }
  for (const input of [
    "echo 'focused check'",
    "/tmp/bash -lc 'focused check'",
    "/bin/bash -lc 'echo focused check'",
    "/bin/bash -lc 'focused check; true'",
    "/bin/bash -lc 'focused check' && true",
    "/bin/bash -lc focused check",
  ]) {
    f.projection.turnItems = [{ ...f.item, input }];
    assert.equal(
      recordCheckedHandoff(f.store, f.receipt, "project", f.projection).phase,
      "unverified",
      input,
    );
  }
  f.projection.turnItems = [
    { ...f.item, input: "/bin/sh -c 'focused check'" },
    {
      ...f.item,
      id: "new-failure",
      ordinal: 2,
      input: "focused check",
      status: "failed",
      exitCode: 1,
    },
  ];
  assert.equal(
    recordCheckedHandoff(f.store, f.receipt, "project", f.projection).checks[0].result,
    "failed",
  );
});

test("an unavailable saved result is retried after a bounded delay without executing any command", async (t) => {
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
  f.store.set(key, {
    ...f.store.get(key)!,
    verifiedAt: new Date(Date.now() - 61000).toISOString(),
  });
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

test("reconciling a shell-wrapped regression check preserves the required command", async (t) => {
  const f = fixture(t);
  const command = "node --test test/native-worker-continuation.test.ts";
  f.store.set(f.key, {
    ...f.store.get(f.key)!,
    contract: { ...f.contract, requiredEvidence: { checks: "required", commands: [command] } },
  });
  saveHandoff(f.store, f.receipt, {
    ...f.receipt.handoff,
    checks: [{ command, result: "passed", evidenceItemId: "stale-item" }],
  });
  f.projection.turnItems = [
    { ...f.item, id: "red", input: `/bin/bash -lc '${command}'`, status: "failed", exitCode: 1 },
    { ...f.item, id: "green", input: `/usr/bin/zsh -lc '${command}'`, ordinal: 2 },
  ];
  const verifier = new TaskCheckVerifier(f.store, async () => f.projection);
  await assert.rejects(
    verifier.reconcileChecks("task", "worker", "run", ["red"], () => {}),
    /latest|match/,
  );
  await verifier.reconcileChecks("task", "worker", "run", ["green"], () => {});
  assert.doesNotThrow(() => assertTaskEvidence(f.store, "task"));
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

test("owned command evidence uses Tot's bound native RPC without external read pairing", async (t) => {
  const f = fixture(t);
  const { WorkerStream } = await import("../src/provider/worker-stream.ts");
  const { T3 } = await import("../src/t3.ts");
  const { T3ChatClient } = await import("../src/chat/t3-client.ts");
  const endpoint = "http://127.0.0.1:4319";
  f.store.set("connection", { owner: "tot", environmentId: "regular", endpoint });
  f.store.set("chat-t3-runtime", { environmentId: "regular", endpoint } as never);
  let duringRead = () => {};
  const rpc = t.mock.method(
    T3ChatClient.prototype,
    "request",
    async (method: string, input: unknown) => {
      assert.equal(method, "orchestration.getThreadProjection");
      assert.deepEqual(input, { threadId: "worker" });
      duringRead();
      return f.projection;
    },
  );
  const stream = new WorkerStream(f.store, new T3(f.store), {} as never, () => {});
  const verifier = new TaskCheckVerifier(f.store, (thread) => stream.threadControls(thread));
  assert.equal((await verifier.verifyHandoff(f.receipt, "project", "completed")).phase, "verified");
  assert.equal(rpc.mock.callCount(), 1);
  f.store.set("chat-t3-auth", { grantId: "new-native-grant" } as never);
  await verifier.verifyHandoff(f.receipt, "project", "completed");
  assert.equal(rpc.mock.callCount(), 2, "native grant changes invalidate cached evidence");
  f.store.set("chat-t3-runtime", { environmentId: "foreign", endpoint } as never);
  await assert.rejects(stream.threadControls("worker"), /pairing|environment/);
  assert.equal(rpc.mock.callCount(), 2, "a different native environment never supplies evidence");
  f.store.set("chat-t3-runtime", { environmentId: "regular", endpoint } as never);
  duringRead = () =>
    f.store.set("connection", { owner: "tot", environmentId: "foreign", endpoint });
  await assert.rejects(stream.threadControls("worker"), /changed during the read/);
  f.store.set("connection", { environmentId: "regular", endpoint });
  await assert.rejects(stream.threadControls("worker"), /separate orchestration:read pairing/);
  assert.equal(rpc.mock.callCount(), 3, "external workers cannot borrow native RPC authority");
});

test("native reconciliation retains the original handoff and corrects exact command references without rerunning", async (t) => {
  const f = fixture(t);
  const input = "node --test " + "test/check.test.ts ".repeat(30);
  f.projection.turnItems = [{ ...f.item, input }];
  const verifier = new TaskCheckVerifier(f.store, async () => f.projection);
  const result = await verifier.reconcileChecks("task", "worker", "run", ["check"], () => {});
  assert.equal(result.verification.phase, "verified");
  assert.notEqual(result.receiptId, f.receipt.receiptId);
  assert.equal(
    f.store.get(`worker-handoff:${f.receipt.receiptId}`)?.handoff.checks[0].command,
    "focused check",
  );
  assert.equal(f.store.get(`worker-handoff:${result.receiptId}`)?.handoff.checks[0].command, input);
  assert.doesNotThrow(() => assertTaskEvidence(f.store, "task"));
  f.store.set("stop:task", true as never);
  assert.throws(() => assertTaskEvidence(f.store, "task"), /stop/);
});

for (const invalid of [
  "foreign",
  "unfinished",
  "unknown",
  "drop",
  "stale",
  "later-failure",
] as const) {
  test(`reconciliation preserves the old handoff with ${invalid} evidence`, async (t) => {
    const f = fixture(t);
    if (invalid === "foreign") f.item.runId = "foreign";
    if (invalid === "unfinished") f.item.status = "running";
    if (invalid === "later-failure")
      f.projection.turnItems.push({ ...f.item, id: "later", ordinal: 2, exitCode: 1 });
    const verifier = new TaskCheckVerifier(f.store, async () => f.projection);
    await assert.rejects(
      verifier.reconcileChecks(
        "task",
        "worker",
        "run",
        invalid === "drop" ? [] : [invalid === "unknown" ? "missing" : "check"],
        () => {
          if (invalid === "stale") throw Error("stale source");
        },
      ),
    );
    assert.equal(
      f.store.get(`worker-handoff:${f.receipt.receiptId}`)?.handoff.checks[0].command,
      "focused check",
    );
    assert.throws(() => assertTaskEvidence(f.store, "task"), /independently verified/);
  });
}

test("evidence inspection exposes exact native command IDs without private reasoning or output", async (t) => {
  const f = fixture(t);
  f.projection.turnItems.push({ id: "private", type: "reasoning", text: "PRIVATE REASONING" });
  const verifier = new TaskCheckVerifier(f.store, async () => f.projection);
  const result = await verifier.inspectChecks("task", "worker", "run", () => {});
  assert.equal(result.commands[0].itemId, "check");
  assert.equal(result.commands[0].exitCode, 0);
  assert.equal(result.runStatus, "completed");
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  assert.throws(() => assertTaskEvidence(f.store, "task"), /independently verified/);
});

test("reconciliation records actual failing native exits and cannot complete the task", async (t) => {
  const f = fixture(t);
  f.item.exitCode = 2;
  const verifier = new TaskCheckVerifier(f.store, async () => f.projection);
  const result = await verifier.reconcileChecks("task", "worker", "run", ["check"], () => {});
  assert.equal(result.verification.checks[0].result, "failed");
  assert.equal(
    f.store.get<{ previousReceiptId?: string }>(`handoff-reconciliation:${result.receiptId}`)
      ?.previousReceiptId,
    f.receipt.receiptId,
  );
  assert.throws(() => assertTaskEvidence(f.store, "task"), /failed check/);
});
