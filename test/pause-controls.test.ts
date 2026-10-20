import test from "node:test";
import assert from "node:assert/strict";
import { stopRun } from "../src/run-stop.ts";
import { Engine } from "../src/engine.ts";

function fixture() {
  const values = new Map(),
    calls = [],
    statuses = new Map([
      ["coordinator-run", "running"],
      ["worker-run", "running"],
    ]);
  const work = {
    id: "work",
    status: "running",
    thread_id: "coordinator",
    run_id: "coordinator-run",
    project_id: "project",
    activity: "[]",
  };
  values.set("workers:work", [{ threadId: "worker", runId: "worker-run", status: "running" }]);
  const store = {
    get: (k, f = null) => (values.has(k) ? values.get(k) : f),
    set: (k, v) => values.set(k, v),
    all: (table: string) => (table === "work" ? [work] : []),
    put: (table: string, row) => {
      if (table === "work") Object.assign(work, row);
    },
    transaction: (f) => f(),
  };
  let missing = false,
    failure = false;
  const t3 = {
    connection: () => ({ environmentId: "fixture" }),
    call: async (name: string | undefined, args: { runId: string }) => {
      calls.push({ name, args });
      if (name === "t3_thread_read")
        return {
          thread: { status: "completed" },
          recentRuns: missing ? [] : [...statuses].map(([runId, status]) => ({ runId, status })),
        };
      if (name === "t3_thread_wait") return { status: statuses.get(args.runId) };
      if (name === "t3_thread_interrupt") {
        if (failure) throw Error("Interrupted connection");
        return {};
      }
      throw Error(name);
    },
  };
  const engine = new Engine(store, t3);
  engine.stopped = true;
  return {
    values,
    store,
    calls,
    statuses,
    t3,
    engine,
    work,
    missing: () => {
      missing = true;
    },
    fail: (value: boolean) => {
      failure = value;
    },
  };
}
const target = { threadId: "worker", runId: "worker-run" };
test("a pending exact-run stop stays pending and confirmation never resends the interrupt", async () => {
  const f = fixture();
  assert.equal((await stopRun(f.store, f.t3, target)).status, "pending");
  assert.equal((await stopRun(f.store, f.t3, target, false)).status, "pending");
  assert.equal((await stopRun(f.store, f.t3, target)).status, "pending");
  f.statuses.set("worker-run", "interrupted");
  assert.deepEqual(await stopRun(f.store, f.t3, target, false), {
    ...target,
    status: "confirmed",
    runStatus: "interrupted",
  });
  assert.deepEqual(
    f.calls.filter((c) => c.name === "t3_thread_interrupt").map((c) => c.args),
    [target],
  );
});
test("concurrent chat and row callers share one request for the same run", async () => {
  const f = fixture();
  const first = stopRun(f.store, f.t3, target);
  assert.strictEqual(stopRun(f.store, f.t3, target), first);
  await first;
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_interrupt").length, 1);
});
test("another terminal run never confirms a missing target; stale work targets never interrupt", async () => {
  const f = fixture();
  f.missing();
  await assert.rejects(stopRun(f.store, f.t3, target), /exact run/);
  await assert.rejects(f.engine.stop("work", "old-run"), /another run/);
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_interrupt").length, 0);
});
test("a failed command exposes failure; explicit retry verifies and can retry the same exact run", async () => {
  const f = fixture();
  f.fail(true);
  await assert.rejects(stopRun(f.store, f.t3, target), /Interrupted connection/);
  f.fail(false);
  assert.equal((await stopRun(f.store, f.t3, target)).status, "pending");
  assert.deepEqual(
    f.calls.filter((c) => c.name === "t3_thread_interrupt").map((c) => c.args),
    [target, target],
  );
});
test("work stop requests every owned target once and completes only after all terminal confirmations", async () => {
  const f = fixture();
  assert.equal(await f.engine.stop("work", "coordinator-run"), "waiting");
  assert.equal(f.work.status, "running");
  assert.equal(await f.engine.finishStop(f.work), "waiting");
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_interrupt").length, 2);
  f.statuses.set("worker-run", "completed");
  f.statuses.set("coordinator-run", "interrupted");
  assert.equal(await f.engine.finishStop(f.work), "cancelled");
  assert.equal(f.store.get("workers:work")[0].status, "completed");
  assert.equal(f.store.get("paused-agents", []).length, 0);
});
test("confirmation reads cannot create stop intent or retry a failed interrupt in the background", async () => {
  const f = fixture();
  await assert.rejects(stopRun(f.store, f.t3, target, false), /No stop request/);
  assert.equal(f.calls.length, 0);
  f.fail(true);
  await assert.rejects(f.engine.stop("work", "coordinator-run"), /Interrupted connection/);
  const count = f.calls.filter((c) => c.name === "t3_thread_interrupt").length;
  await assert.rejects(f.engine.finishStop(f.work), /No stop request/);
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_interrupt").length, count);
});
test("an unverified worker run cannot be reported stopped", async () => {
  const f = fixture();
  f.store.set("workers:work", [{ threadId: "worker", status: "unverified" }]);
  f.statuses.set("coordinator-run", "completed");
  assert.equal(await f.engine.stop("work", "coordinator-run"), "waiting");
  assert.equal(f.work.status, "running");
  assert.equal(f.store.get("stop:work").completed, false);
  assert.equal(f.calls.filter((c) => c.name === "t3_thread_interrupt").length, 0);
});
