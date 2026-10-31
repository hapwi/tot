import type { Agent, WorkSummaryItem } from "./api.ts";

/** Use the authorized shell/task metadata already in memory, as T3's thread list does. */
export function knownThreadAgent(threadId: string, environmentId: string | undefined,
  primary: string | undefined, agents: readonly Agent[], tasks: readonly WorkSummaryItem[]): Agent | undefined {
  const environment = environmentId ?? primary;
  if (!environment) return;
  const known = agents.find(agent => agent.threadId === threadId && (agent.environmentId ?? primary) === environment);
  if (known) return { ...known, environmentId: environment };
  for (const task of tasks) {
    const thread = task.threads.find(thread => thread.threadId === threadId && (thread.environmentId ?? primary) === environment);
    if (!thread) continue;
    return { environmentId: environment, threadId, title: thread.title || task.title,
      projectId: thread.projectId ?? task.projectId, projectTitle: task.project,
      providerInstanceId: thread.provider?.instanceId ?? null, driverKind: thread.provider?.driverKind ?? null,
      model: thread.model, status: thread.status, updatedAt: task.updatedAt, startedAt: null,
      requestedAt: null, runId: null, parentThreadId: null, ownedByTot: true };
  }
}
