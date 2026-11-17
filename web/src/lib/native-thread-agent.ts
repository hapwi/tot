import type { Agent, WorkSummaryItem } from "./api.ts";
import type { ChatProjection } from "../../../src/chat/contracts.ts";

/** The active run can use a different model from the thread's next-run selection. */
export function nativeThreadModel(
  projection: Pick<ChatProjection, "thread" | "providerThreads"> | null,
  run: ChatProjection["runs"][number] | null,
  agent: Pick<Agent, "providerInstanceId" | "driverKind" | "model">,
) {
  const thread = projection?.thread;
  const providerInstanceId = run?.providerInstanceId ?? thread?.providerInstanceId;
  if (!providerInstanceId) return agent;
  const providerThreadId = run ? run.providerThreadId : thread?.activeProviderThreadId;
  const providerThread = projection?.providerThreads.find(
    (item) => item.id === providerThreadId && item.providerInstanceId === providerInstanceId,
  );
  const selection = run?.modelSelection ?? thread?.modelSelection;
  const reported = providerThread?.nativeMetadata?.modelSelection;
  const model =
    run &&
    providerThread?.lastRunOrdinal === run.ordinal &&
    reported?.instanceId === providerInstanceId &&
    typeof reported.model === "string"
      ? reported.model
      : selection?.model;
  return {
    providerInstanceId,
    driverKind:
      providerThread?.driver ??
      (agent.providerInstanceId === providerInstanceId ? agent.driverKind : null),
    model: typeof model === "string" ? model : null,
  };
}

/** A registered persona is a native conversation, not a repository workspace. */
export function personaThreadAgent(
  persona: {
    threadId?: string | null;
    name: string;
    startedAt?: string | null;
    attention?: string;
  },
  environmentId: string,
): Agent | undefined {
  if (!persona.threadId || !environmentId) return;
  return {
    threadId: persona.threadId,
    environmentId,
    title: persona.name,
    projectId: null,
    projectTitle: null,
    providerInstanceId: null,
    driverKind: null,
    model: null,
    status: persona.attention ? "waiting" : "running",
    updatedAt: null,
    startedAt: persona.startedAt ?? null,
    requestedAt: null,
    runId: null,
    parentThreadId: null,
    ownedByTot: true,
  };
}

/** Use the authorized shell/task metadata already in memory, as T3's thread list does. */
export function knownThreadAgent(
  threadId: string,
  environmentId: string | undefined,
  primary: string | undefined,
  agents: readonly Agent[],
  tasks: readonly WorkSummaryItem[],
): Agent | undefined {
  const environment = environmentId ?? primary;
  if (!environment) return;
  const known = agents.find(
    (agent) => agent.threadId === threadId && (agent.environmentId ?? primary) === environment,
  );
  if (known) return { ...known, environmentId: environment };
  for (const task of tasks) {
    const thread = task.threads.find(
      (thread) => thread.threadId === threadId && (thread.environmentId ?? primary) === environment,
    );
    if (!thread) continue;
    return {
      environmentId: environment,
      threadId,
      title: thread.title || task.title,
      projectId: thread.projectId ?? task.projectId,
      projectTitle: task.project,
      providerInstanceId: thread.provider?.instanceId ?? null,
      driverKind: thread.provider?.driverKind ?? null,
      model: thread.model,
      status: thread.status,
      updatedAt: task.updatedAt,
      startedAt: null,
      requestedAt: null,
      runId: null,
      parentThreadId: null,
      ownedByTot: true,
    };
  }
}
