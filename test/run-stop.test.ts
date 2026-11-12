import test from "node:test";
import assert from "node:assert/strict";
import type { Store } from "../src/store.ts";
import type { T3 } from "../src/t3.ts";
import { stopRun } from "../src/run-stop.ts";

const target = { threadId: "thread", runId: "run" };
const environmentId = "env";

function harness() {
  const records = new Map<string, unknown>();
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let status = "running";
  let interruptError: Error | null = null;
  const store = {
    get: (key: string) => records.get(key) ?? null,
    set: (key: string, value: unknown) => {
      records.set(key, value);
    },
  } as unknown as Store;
  const t3 = {
    connection: () => ({ environmentId }),
    call: async (name: string, args: Record<string, unknown> = {}) => {
      calls.push({ name, args });
      if (name === "t3_thread_read") return { recentRuns: [{ runId: target.runId, status }] };
      if (name === "t3_thread_interrupt") {
        if (interruptError) throw interruptError;
        return {};
      }
      if (name === "t3_thread_wait") return { status };
      throw new Error(name);
    },
  } as unknown as T3;
  const key = `run-stop:${JSON.stringify([environmentId, target.threadId, target.runId])}`;
  return {
    store,
    t3,
    calls,
    fail(message: string) {
      interruptError = new Error(message);
    },
    setStatus(next: string) {
      status = next;
    },
    saved: () => records.get(key) as { requestedAt?: string; sent?: boolean } | undefined,
    named: (name: string) => calls.filter((call) => call.name === name),
  };
}

test("a failed interrupt stays recorded so observation reads the run without interrupting again", async () => {
  const f = harness();
  f.fail("interrupt failed");
  await assert.rejects(stopRun(f.store, f.t3, target), /interrupt failed/);
  assert.equal(f.saved()?.sent, false);
  assert.equal(typeof f.saved()?.requestedAt, "string");
  const interrupts = f.named("t3_thread_interrupt").length;
  const reads = f.named("t3_thread_read").length;
  assert.equal((await stopRun(f.store, f.t3, target, false)).status, "pending");
  assert.equal(f.named("t3_thread_interrupt").length, interrupts);
  assert.equal(f.named("t3_thread_read").length, reads + 1);
  assert.equal(f.saved()?.sent, false);
  f.setStatus("interrupted");
  assert.deepEqual(await stopRun(f.store, f.t3, target, false), {
    ...target,
    status: "confirmed",
    runStatus: "interrupted",
  });
  assert.equal(f.named("t3_thread_interrupt").length, interrupts);
  assert.equal(f.saved()?.sent, false);
});

test("observation without a saved stop throws before reading or interrupting", async () => {
  const f = harness();
  await assert.rejects(
    stopRun(f.store, f.t3, target, false),
    /No stop request is recorded for this run\./,
  );
  assert.deepEqual(f.calls, []);
});

test("an explicit stop sends the interrupt once", async () => {
  const f = harness();
  assert.equal((await stopRun(f.store, f.t3, target)).status, "pending");
  assert.equal((await stopRun(f.store, f.t3, target, true)).status, "pending");
  assert.deepEqual(
    f.named("t3_thread_interrupt").map((call) => call.args),
    [{ threadId: target.threadId, runId: target.runId }],
  );
  assert.equal(f.saved()?.sent, true);
});
