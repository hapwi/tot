import { T3ChatClient } from "./chat/t3-client.ts";
import type { ChatProjection } from "./chat/contracts.ts";
import type { Store } from "./store.ts";
import type { T3 } from "./t3.ts";
import type { WorkRow } from "./shared/records.ts";
import type { WorkerRecord } from "./shared/settings.ts";
import type { T3ToolOutput } from "./shared/t3-contracts.ts";

const stopped = new Set(["cancelled", "interrupted", "rolled_back"]);
const notifications = new Set(["background_command", "command", "subagent", "delegated_task", "background_task"]);

/** Native late-command/subagent wakes retain T3's work clock; they are not new assignments. */
export async function nativeWorkerContinuation(
  store: Store,
  worker: T3,
  work: WorkRow,
  owner: WorkerRecord,
  data: T3ToolOutput<"t3_thread_read">,
): Promise<WorkerRecord | null> {
  const runtime = store.get("chat-t3-runtime"), connection = worker.connection();
  if (connection?.owner !== "tot" || !runtime || runtime.environmentId !== owner.environmentId ||
    connection.environmentId !== runtime.environmentId || connection.endpoint !== runtime.endpoint ||
    !owner.runId || owner.runId === data.thread.latestRunId || data.thread.parentThreadId ||
    data.thread.archived || data.thread.settled ||
    !["saved", "sending", "preparing", "queued", "starting", "running", "waiting", "waiting_for_workers",
      "recovering", "unverified", "blocked", "failed"].includes(work.status))
    return null;
  const savedOwners = JSON.stringify(store.get(`workers:${work.id}`));
  const current = () => worker.connection()?.owner === "tot" &&
    worker.connection()?.environmentId === runtime.environmentId &&
    worker.connection()?.endpoint === runtime.endpoint &&
    JSON.stringify(store.get("chat-t3-runtime")) === JSON.stringify(runtime) &&
    JSON.stringify(store.get(`workers:${work.id}`)) === savedOwners &&
    store.all("work", "id=?", work.id)[0]?.status === work.status &&
    !store.get(`stop:${work.id}`);
  if (!current()) return null;
  // Use Tot's existing authenticated, supported RPC. No browser cookies, new grant or native DB read.
  const client = new T3ChatClient(store);
  let projection: ChatProjection;
  try {
    projection = await client.request("orchestration.getThreadProjection", { threadId: owner.threadId });
  } finally {
    client.close();
  }
  if (!current() || projection.thread.id !== owner.threadId ||
    projection.thread.projectId !== owner.projectId || projection.thread.lineage.parentThreadId ||
    projection.thread.archivedAt || projection.thread.deletedAt)
    return null;
  const original = projection.runs.find(run => run.id === owner.runId);
  const latest = projection.runs.find(run => run.id === data.thread.latestRunId);
  if (!original || !latest || latest.ordinal <= original.ordinal ||
    latest.ordinal - original.ordinal > 16 || stopped.has(latest.status) ||
    (owner.modelSelection?.instanceId != null &&
      original.providerInstanceId !== owner.modelSelection.instanceId) ||
    projection.runs.some(run => run.ordinal > latest.ordinal))
    return null;
  const chain = projection.runs.filter(run => run.ordinal >= original.ordinal && run.ordinal <= latest.ordinal)
    .sort((a, b) => a.ordinal - b.ordinal);
  if (chain.length !== latest.ordinal - original.ordinal + 1 ||
    [...(owner.continuations ?? []), ...(owner.acceptedContinuations ?? []), ...(owner.userContinuations ?? [])]
      .some(link => store.get(`stopped-run:${link.from}`) || store.get(`stopped-run:${link.to}`)))
    return null;
  const links = [];
  for (let i = 1; i < chain.length; i++) {
    const previous = chain[i - 1]!, run = chain[i]!;
    const inputId = `turn-item:message:${encodeURIComponent(run.userMessageId)}`;
    const input = projection.turnItems.find(item => item.id === inputId);
    if (!previous.providerThreadId || previous.providerThreadId !== run.providerThreadId ||
      previous.providerInstanceId !== run.providerInstanceId ||
      JSON.stringify(previous.modelSelection) !== JSON.stringify(run.modelSelection) ||
      !previous.startedAt || !run.workStartedAt ||
      run.workStartedAt !== (previous.workStartedAt ?? previous.startedAt) ||
      run.threadId !== owner.threadId || stopped.has(previous.status) || stopped.has(run.status) ||
      store.get(`stopped-run:${previous.id}`) || store.get(`stopped-run:${run.id}`) ||
      input?.type !== "notification" || !notifications.has(String((input.source as { kind?: unknown } | null)?.kind ?? "")) ||
      !run.rootNodeId || input.nodeId !== run.rootNodeId || input.runId !== run.id ||
      input.threadId !== owner.threadId || input.providerThreadId !== run.providerThreadId)
      return null;
    links.push({ from: previous.id, to: run.id, itemId: String(input.id) });
  }
  return current() ? {
    ...owner, runId: latest.id, status: latest.status, previousRunId: owner.runId,
    continuations: [...(owner.continuations ?? []), ...links].slice(-50),
    continuationObservedAt: new Date().toISOString(),
  } : null;
}
