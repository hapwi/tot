import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import type { T3 } from "../src/t3.ts";
const { resumeAgent } = await import(process.env.TOT_RESUME_MODULE ?? "../src/job-control.ts");

function fixture(t: test.TestContext, owned = true) {
  const directory = mkdtempSync(join(tmpdir(), "tot-resume-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const target = { environmentId: "owned", threadId: "thread", runId: "cut" };
  const paused = {
    ...target,
    projectId: "project",
    title: "Work",
    status: "interrupted",
    resumable: true,
    stoppedByUser: true,
  };
  store.set("paused-agents", [paused]);
  store.put("work", {
    id: "request",
    project_id: "project",
    coordinator_id: "tot",
    request: "Fix this",
    prompt: "",
    status: "interrupted",
    created_at: "2026-11-01",
    updated_at: "2026-11-01",
  });
  store.set("workers:request", [paused]);
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  let fail = false;
  let release: (() => void) | undefined;
  let barrier: Promise<void> = Promise.resolve();
  const accepted = {
    threadId: "thread",
    runId: "continued",
    messageId: "message",
    status: "starting",
    delivery: "started",
  };
  const t3 = {
    connection: () => ({
      environmentId: "owned",
      credentialId: "credential",
      ...(owned ? { owner: "tot" } : {}),
    }),
    call: async (name: string, input: Record<string, unknown>) => {
      calls.push({ name, input });
      if (name === "t3_thread_read")
        return {
          thread: { latestRunId: "cut", activeRunId: null },
          recentRuns: [{ runId: "cut", status: "interrupted" }],
        };
      await barrier;
      if (fail) throw Error("Reply lost after acceptance");
      return accepted;
    },
  } as unknown as T3;
  return {
    store,
    target,
    t3,
    calls,
    accepted,
    fail: (value: boolean) => {
      fail = value;
    },
    block: () => {
      barrier = new Promise((resolve) => {
        release = resolve;
      });
    },
    release: () => release?.(),
  };
}

test("owned Play dispatches without a history read and shares concurrent clicks", async (t) => {
  const f = fixture(t);
  f.block();
  const first = resumeAgent(f.store, f.t3, f.target),
    second = resumeAgent(f.store, f.t3, f.target);
  assert.deepEqual(
    f.calls.map((call) => call.name),
    ["t3_thread_send"],
  );
  assert.strictEqual(first, second);
  assert.equal(f.calls[0].input.resumeRunId, "cut");
  f.release();
  assert.deepEqual(await first, f.accepted);
  assert.deepEqual(await resumeAgent(f.store, f.t3, f.target), f.accepted);
  assert.equal(f.calls.length, 1);
  assert.equal(f.store.get("workers:request", [])[0].runId, "continued");
  assert.equal(f.store.all("work")[0].request, "Fix this");
});

test("an uncertain resume replays the exact durable command identity after reconstruction", async (t) => {
  const f = fixture(t);
  f.fail(true);
  await assert.rejects(resumeAgent(f.store, f.t3, f.target), /Reply lost/);
  const intent = f.store.get("resume-run:cut");
  assert.ok(intent?.clientRequestId);
  assert.equal(f.store.get("paused-agents", []).length, 1);
  f.fail(false);
  await resumeAgent(f.store, f.t3, f.target);
  assert.deepEqual(
    f.calls.map((call) => call.input.clientRequestId),
    [intent.clientRequestId, intent.clientRequestId],
  );
});

test("Play preserves manual task gates and refuses a saved receipt from another thread", async (t) => {
  const f = fixture(t);
  f.store.set("ordered-work", { items: [{ workId: "request", gate: "hold" }] } as never);
  await assert.rejects(resumeAgent(f.store, f.t3, f.target), /manual hold/);
  assert.equal(f.calls.length, 0);
  f.store.set("ordered-work", null);
  f.store.set("resume-run:cut", {
    threadId: "other",
    runId: "cut",
    clientRequestId: "same",
    accepted: f.accepted,
  } as never);
  await assert.rejects(resumeAgent(f.store, f.t3, f.target), /another worker thread/);
  assert.equal(f.calls.length, 0);
});

test("external workers retain the supported exact-run read and do not receive Tot's resume extension", async (t) => {
  const f = fixture(t, false);
  await resumeAgent(f.store, f.t3, f.target);
  assert.deepEqual(
    f.calls.map((call) => call.name),
    ["t3_thread_read", "t3_thread_send"],
  );
  assert.equal(f.calls[1].input.resumeRunId, undefined);
});
