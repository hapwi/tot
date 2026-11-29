import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { dispatchNativeProject } from "../src/chat/native-project-dispatch.ts";
import { nativeProjection, nativeRun, nativeThread } from "./fixtures/native-projection.ts";
import type { T3ChatClient } from "../src/chat/t3-client.ts";

function fixture(
  t: test.TestContext,
  operation: "t3_thread_launch" | "t3_thread_send" = "t3_thread_launch",
) {
  const directory = mkdtempSync(join(tmpdir(), "tot-native-project-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const key = "native-mcp:accepted-task" as const;
  store.set(key, {
    phase: "uncertain",
    environmentId: "owned",
    tool: operation,
    projectId: "project",
    assignmentWorkId: "task",
    source: {},
    workspaceStrategy: null,
    coordination: null,
    brief: null,
    createdAt: "fixture",
  });
  const calls: { tag: string; input: any }[] = [];
  const target = nativeProjection({ thread: nativeThread("worker") });
  let fail = false,
    current = true,
    environmentId = "owned";
  const rpc = {
    runtime: () => ({ environmentId }),
    request: async (tag: string, input: any, options?: { mutation?: boolean }) => {
      calls.push({ tag, input });
      if (tag === "orchestration.getThreadProjection") return target;
      assert.equal(options?.mutation, true);
      assert.equal(
        store.get(key)?.native?.commandId,
        input.commandId,
        "persist before native execution",
      );
      if (fail) throw Error("Native response lost");
      if (tag === "orchestration.launchThread")
        return {
          threadId: input.threadId,
          resumed: false,
          projection: nativeProjection({
            thread: nativeThread(input.threadId),
            runs: [
              nativeRun("worker-run", input.threadId, "running", {
                userMessageId: input.initialMessage.messageId,
              }),
            ],
          }),
        };
      assert.equal(tag, "orchestration.sendToThread", "no MCP execution or fallback");
      return {
        threadId: input.threadId,
        messageId: input.messageId,
        runId: "next-run",
        status: "running",
        delivery: "steered",
      };
    },
  } as unknown as Pick<T3ChatClient, "runtime" | "request">;
  const owner = {
    receiptKey: key,
    environmentId: "owned",
    runtimeMode: "approval-required",
    interactionMode: "default",
    assertCurrent: () => {
      if (!current) throw Error("Former caller");
    },
  };
  const args =
    operation === "t3_thread_launch"
      ? {
          projectId: "project",
          title: "Fix the panel",
          message: "Prepared contract",
          runtimeMode: "approval-required",
          modelSelection: { instanceId: "codex", model: "chosen" },
          workspaceStrategy: { type: "worktree", baseRef: "main", branch: "fix/panel" },
        }
      : { threadId: "worker", message: "Keep the current worker", mode: "auto" };
  return {
    store,
    key,
    calls,
    owner,
    target,
    args,
    invoke: () => dispatchNativeProject(rpc, store, operation, args, owner),
    loseResponse: () => {
      fail = true;
    },
    restore: () => {
      fail = false;
    },
    revoke: () => {
      current = false;
    },
    changeEnvironment: () => {
      environmentId = "other";
    },
  };
}

test("native project launch records exact identities before dispatch and returns the canonical acceptance", async (t) => {
  const f = fixture(t);
  const result = await f.invoke();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].tag, "orchestration.launchThread");
  const input = f.calls[0].input;
  assert.deepEqual(input.workspaceStrategy, f.args.workspaceStrategy);
  assert.equal(input.initialMessage.text, "Prepared contract");
  assert.equal(
    (result.structuredContent as { threadId?: string }).threadId,
    f.store.get(f.key)?.threadId,
  );
  assert.equal((result.structuredContent as { runId?: string }).runId, "worker-run");
  assert.equal(
    f.store.get(f.key)?.phase,
    "uncertain",
    "only canonical routing records final acceptance",
  );
});

test("a lost native response retains the same command, thread and input without an MCP fallback", async (t) => {
  const f = fixture(t);
  f.loseResponse();
  await assert.rejects(f.invoke(), /response lost/);
  const saved = f.store.get(f.key)!;
  assert.ok(saved.threadId);
  assert.ok(saved.native?.messageId);
  f.restore();
  await f.invoke();
  assert.deepEqual(
    f.calls[0].input,
    f.calls[1].input,
    "reconciliation can reuse the native receipt",
  );
  assert.deepEqual(
    f.calls.map((call) => call.tag),
    ["orchestration.launchThread", "orchestration.launchThread"],
  );
});

test("native worker delivery retains queue, steer, restart and exact resume semantics", async (t) => {
  for (const mode of ["auto", "queue", "steer", "restart", "steer_or_start"]) {
    const f = fixture(t, "t3_thread_send");
    f.args.mode = mode;
    Object.assign(f.args, { resumeRunId: "original-run" });
    const result = await f.invoke();
    const call = f.calls.at(-1)!;
    assert.equal(call.tag, "orchestration.sendToThread");
    assert.equal(call.input.mode, mode);
    assert.equal(call.input.resumeRunId, "original-run");
    assert.equal((result.structuredContent as { runId?: string }).runId, "next-run");
  }
});

test("a changed native intent cannot reuse a saved command after uncertainty", async (t) => {
  const f = fixture(t);
  f.loseResponse();
  await assert.rejects(f.invoke(), /response lost/);
  const original = f.store.get(f.key)?.native;
  f.args.message = "A different instruction";
  f.restore();
  await assert.rejects(f.invoke(), /intent changed/);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.store.get(f.key)?.native, original);
});

test("native dispatch refuses a former caller, changed environment, project, access ceiling and Plan escape", async (t) => {
  const stopped = fixture(t);
  stopped.revoke();
  await assert.rejects(stopped.invoke(), /Former caller/);
  assert.equal(stopped.calls.length, 0);
  const changed = fixture(t);
  changed.changeEnvironment();
  await assert.rejects(changed.invoke(), /environment changed/);
  assert.equal(changed.calls.length, 0);
  const elevated = fixture(t);
  elevated.args.runtimeMode = "full-access";
  await assert.rejects(elevated.invoke(), /access or Plan/);
  assert.equal(elevated.calls.length, 0);
  const planning = fixture(t, "t3_thread_send");
  planning.owner.interactionMode = "plan";
  await assert.rejects(planning.invoke(), /access or Plan/);
  assert.deepEqual(
    planning.calls.map((call) => call.tag),
    ["orchestration.getThreadProjection"],
  );
  const other = fixture(t, "t3_thread_send");
  other.target.thread.projectId = "another";
  await assert.rejects(other.invoke(), /accepted project worker/);
  assert.equal(other.calls.length, 1);
  const settled = fixture(t, "t3_thread_send");
  settled.target.thread.settledAt = "2026-11-28T00:00:00Z";
  await assert.rejects(settled.invoke(), /closed or settled.*fresh project thread/);
  assert.deepEqual(settled.calls.map((call) => call.tag), ["orchestration.getThreadProjection"]);
});
