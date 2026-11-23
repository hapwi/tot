import type { T3ChatCoordinator } from "./coordinator.ts";
import { projectAuthorized } from "../connections.ts";
import { stopAgent } from "../job-control.ts";

const live = new Set(["preparing", "starting", "running", "waiting"]);

/** Stop only the named direct handoffs from the selected parent run. */
export async function stopDelegatedRuns(
  chat: T3ChatCoordinator,
  {
    threadId,
    runId,
    environmentId,
    taskIds,
  }: {
    threadId: string;
    runId: string;
    environmentId: string;
    taskIds: readonly string[];
  },
) {
  const assertEnvironment = () => {
    if (chat.rpc.runtime().environmentId !== environmentId)
      throw new Error("The selected work belongs to a different host.");
  };
  assertEnvironment();
  const parent = await chat.rpc.request("orchestration.getThreadProjection", { threadId });
  if (
    parent.thread.id !== threadId ||
    parent.thread.deletedAt ||
    parent.thread.archivedAt ||
    !projectAuthorized(chat.store, parent.thread.projectId, environmentId)
  )
    throw new Error("Choose an authorized parent task.");
  const selected = [...new Set(taskIds)];
  if (selected.length < 1 || selected.length > 6) throw new Error("Select up to six handoffs.");
  const targets = await Promise.all(
    selected.map(async (taskId) => {
      const task = parent.subagents.find(
        (item) =>
          item.id === taskId &&
          item.runId === runId &&
          item.origin === "app_owned" &&
          item.childThreadId,
      );
      if (!task?.childThreadId)
        throw new Error("A selected handoff does not belong to this parent run.");
      if (!["pending", "running", "waiting"].includes(task.status)) return null;
      const child = await chat.rpc.request("orchestration.getThreadProjection", {
        threadId: task.childThreadId,
      });
      if (
        child.thread.id !== task.childThreadId ||
        child.thread.projectId !== parent.thread.projectId ||
        child.thread.lineage.parentThreadId !== parent.thread.id ||
        child.thread.lineage.relationshipToParent !== "subagent" ||
        child.thread.deletedAt
      )
        throw new Error("A selected task's child identity changed.");
      const activeRun = child.runs.findLast((run) => live.has(run.status));
      if (!activeRun) {
        if (child.runs.some((run) => run.delegatedTaskId === task.id && run.status === "queued"))
          throw new Error("A selected handoff is still starting. Retry when its run is ready.");
        return null;
      }
      const initial =
        activeRun.ordinal === 1 &&
        child.thread.forkedFrom?.type === "node" &&
        child.thread.forkedFrom.nodeId === task.id;
      if (activeRun.delegatedTaskId !== task.id && !initial)
        throw new Error("That child is already handling another request.");
      return { threadId: child.thread.id, runId: activeRun.id };
    }),
  );
  assertEnvironment();
  const outcomes = await Promise.all(
    targets.map(async (target, index) => {
      if (!target) return { taskId: selected[index], status: "finished" };
      try {
        const result = await stopAgent(
          chat.store,
          chat.worker,
          {
            ...target,
            environmentId,
            stopMode: "stop",
          },
          true,
          assertEnvironment,
        );
        return { taskId: selected[index], status: result.status };
      } catch (error) {
        return {
          taskId: selected[index],
          status: "unconfirmed",
          error: error instanceof Error ? error.message : "The stop could not be confirmed.",
        };
      }
    }),
  );
  return { outcomes };
}
