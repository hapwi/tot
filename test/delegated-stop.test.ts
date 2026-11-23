import test from "node:test";
import assert from "node:assert/strict";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { stopDelegatedRuns } from "../src/chat/delegated-stop.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeProjection, nativeRun, nativeThread } from "./fixtures/native-projection.ts";
import type { ChatProjection } from "../src/chat/contracts.ts";

test("a scoped stop rejects an unrelated handoff before any mutations and stops only checked children", async (t) => {
  const { store, worker, coordinator } = coordinatorFixture(t, T3ChatCoordinator);
  store.set("connection", { owner: "tot", environmentId: "host" } as never);
  store.set("discovery", {
    providers: [],
    projects: [{ id: "p", title: "Project", workspaceRoot: "/project" }],
  } as never);
  t.mock.method(coordinator.rpc, "runtime", () => ({ environmentId: "host" }));
  const ids = ["a", "b", "unrelated"];
  const parent = nativeProjection({
    thread: nativeThread("parent", { projectId: "p" }),
    subagents: ids.map((id) => ({
      id,
      runId: id === "unrelated" ? "another-parent-run" : "parent-run",
      childThreadId: `child-${id}`,
      status: "running",
      origin: "app_owned",
    })) as ChatProjection["subagents"],
  });
  const child = (id: string, taskId = id) =>
    nativeProjection({
      thread: nativeThread(`child-${id}`, {
        projectId: "p",
        forkedFrom: { type: "node", nodeId: id },
        lineage: {
          parentThreadId: "parent",
          rootThreadId: "parent",
          relationshipToParent: "subagent",
        },
      }),
      runs: [
        nativeRun(
          `run-${id}`,
          `child-${id}`,
          "running",
          taskId === id ? { ordinal: 1 } : { ordinal: 2, delegatedTaskId: taskId },
        ),
      ],
    });
  const projections = new Map([
    ["parent", parent],
    ...ids.map((id) => [`child-${id}`, child(id)] as const),
  ]);
  t.mock.method(coordinator.rpc, "request", async (_method: string, args: { threadId: string }) =>
    projections.get(args.threadId),
  );
  const stopped: string[] = [];
  t.mock.method(
    worker,
    "call",
    async (method: string, input: { threadId: string; runId?: string }) => {
      if (method === "t3_thread_read")
        return {
          thread: { id: input.threadId, projectId: "p" },
          recentRuns: [{ runId: input.threadId.replace("child-", "run-"), status: "running" }],
        };
      if (method === "t3_thread_interrupt") stopped.push(input.runId!);
      return { status: "cancelled" };
    },
  );
  const input = { threadId: "parent", runId: "parent-run", environmentId: "host" };
  await assert.rejects(
    stopDelegatedRuns(coordinator, { ...input, taskIds: ["a", "unrelated"] }),
    /parent run/,
  );
  projections.set("child-b", child("b", "new-task"));
  await assert.rejects(
    stopDelegatedRuns(coordinator, { ...input, taskIds: ["a", "b"] }),
    /another request/,
  );
  assert.deepEqual(stopped, []);
  assert.deepEqual(await stopDelegatedRuns(coordinator, { ...input, taskIds: ["a"] }), {
    outcomes: [{ taskId: "a", status: "confirmed" }],
  });
  assert.deepEqual(stopped, ["run-a"]);
  assert.equal(store.get("stopped-run:parent-run"), null);
  assert.equal(store.get("stopped-run:run-b"), null);
});
