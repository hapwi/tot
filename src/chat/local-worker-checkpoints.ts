import { checkpointLocalWork } from "../../foundry/local-checkpoints.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { ChatProjection } from "./contracts.ts";

export const localWorkerKey = (environment: string, thread: string) =>
  "foundry-local-worker:" + JSON.stringify([environment, thread]);

export type LocalWorker = { projectId: string; root: string; parent: string; taskId: string; completedAt?: string };

export const localCheckpointTool = {
  name: "tot_foundry_checkpoint",
  description: "Save the shared local project's current source as a Foundry checkpoint. All workers use the same local files. Git publication is separate.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

/** V2 owns task completion. Capture even when the worker ends without a final tool call. */
export async function checkpointWorkerResults(chat: T3ChatCoordinator, projection: ChatProjection) {
  const environmentId = chat.rpc.runtime().environmentId;
  if (!environmentId) return;
  for (const task of projection.subagents ?? []) {
    if (task.origin !== "app_owned" || !task.childThreadId || !task.completedAt ||
        task.threadId !== projection.thread.id) continue;
    const key = localWorkerKey(environmentId, task.childThreadId);
    const worker = chat.store.get<LocalWorker>(key);
    if (!worker || worker.parent !== task.threadId || worker.projectId !== projection.thread.projectId ||
        worker.taskId !== task.id || worker.completedAt === task.completedAt) continue;
    const project = (await chat.rpc.projectSnapshot()).find(p => p.id === worker.projectId);
    if (project?.workspaceRoot !== worker.root) continue;
    await checkpointLocalWork(chat.store, { environmentId, projectId: worker.projectId, root: worker.root,
      threadId: task.childThreadId, runId: task.id }, "checkpoint");
    chat.store.set(key, { ...worker, completedAt: task.completedAt });
  }
}
