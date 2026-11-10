import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { HostAssignments } from "../src/host-assignments.ts";

const intent = {
  taskId: "canonical-task",
  taskRevision: 3,
  projectId: "peer-project",
  source: {
    hostId: "primary",
    environmentId: "primary-environment",
    sessionId: "session",
    epoch: "epoch",
    workId: "accepted-input",
    runId: "coordinator-run",
  },
};
function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-host-assignment-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { store, directory, assignments: new HostAssignments(store) };
}

test("peer reservations retain exact task/source/thread identity across retries and reopening without starting work", (t) => {
  const f = fixture(t);
  const reservation = f.assignments.reserve("paired-primary", "peer", "request", intent, 100);
  const reordered = {
    ...intent,
    source: Object.fromEntries(Object.entries(intent.source).reverse()),
  };
  assert.deepEqual(
    f.assignments.reserve("paired-primary", "peer", "request", reordered, 200),
    reservation,
  );
  const reopened = new Store(f.directory);
  try {
    assert.deepEqual(
      new HostAssignments(reopened).read("paired-primary", "peer", "request", 300),
      reservation,
    );
  } finally {
    reopened.close();
  }
  assert.equal(reservation.threadId, `tot-worker:${reservation.id}`);
  assert.equal(reservation.state, "reserved");
  assert.equal(f.store.all("work").length, 0);
  assert.equal("runId" in reservation, false, "a reserved thread has no accepted run");
});

test("an assignment key cannot adopt another task, source epoch, project or revision", (t) => {
  const f = fixture(t);
  f.assignments.reserve("actor", "peer", "request", intent);
  for (const change of [
    { ...intent, taskId: "another-task" },
    { ...intent, taskRevision: 4 },
    { ...intent, scopeBasis: "a".repeat(64) },
    { ...intent, projectId: "another-project" },
    { ...intent, source: { ...intent.source, epoch: "replacement-epoch" } },
  ])
    assert.throws(
      () => f.assignments.reserve("actor", "peer", "request", change),
      /another task, revision or source/,
    );
  assert.throws(
    () =>
      f.assignments.reserve("actor", "peer", "injected", {
        ...intent,
        command: { type: "thread.create" },
      }),
    /supported assignment fields/,
  );
  assert.throws(
    () =>
      f.assignments.reserve("actor", "peer", "missing", { ...intent, source: { workId: "input" } }),
    /source identity fields/,
  );
});

test("reservation identities and reads remain separate for paired actors and cloned environment IDs", (t) => {
  const f = fixture(t);
  const a = f.assignments.reserve("primary-a", "same-env", "request", intent);
  const b = f.assignments.reserve("primary-b", "same-env", "request", intent);
  assert.notEqual(a.threadId, b.threadId);
  assert.deepEqual(f.assignments.read("primary-b", "same-env", "request"), b);
  assert.throws(
    () => f.assignments.read("primary-c", "same-env", "request"),
    /No assignment reservation/,
  );
  assert.throws(
    () => f.assignments.read("primary-a", "another-env", "request"),
    /No assignment reservation/,
  );
});

test("unused reservations expire without aliasing an old key or allowing unbounded live reservations", (t) => {
  const f = fixture(t);
  const first = f.assignments.reserve("actor", "peer", "request-0", intent, 100);
  for (let index = 1; index < 128; index++)
    f.assignments.reserve("actor", "peer", `request-${index}`, intent, 100);
  assert.throws(
    () => f.assignments.reserve("actor", "peer", "overflow", intent, 100),
    /too many unused/,
  );
  assert.throws(() => f.assignments.read("actor", "peer", "request-0", first.expiresAt), /expired/);
  assert.throws(
    () => f.assignments.reserve("actor", "peer", "request-0", intent, first.expiresAt),
    /expired/,
  );
  const next = f.assignments.reserve("actor", "peer", "new-request", intent, first.expiresAt);
  assert.notEqual(next.threadId, first.threadId);
});
