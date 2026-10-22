import type { WorkerRecord } from "./shared/settings.ts";
import type { T3 } from "./t3.ts";
import { createHash } from "node:crypto";
import { stopRun } from "./run-stop.ts";
import type { Store } from "./store.ts";
const stopped = new Set(["interrupted", "cancelled"]);
export function rememberStoppedAgent(store: Store, worker: WorkerRecord) {
  if (!worker.runId || !stopped.has(worker.status)) return;
  const saved = store.get("paused-agents", []).filter((agent) => agent.runId !== worker.runId);
  store.set(
    "paused-agents",
    [...saved, { ...worker, resumable: true, stoppedByUser: true }].slice(-50),
  );
}
/** The client for the environment a run belongs to; the primary when none is named. */
function runClient(primary: T3, environmentId: string | undefined | null) {
  if (!environmentId || environmentId === primary.connection()?.environmentId) return primary;
  const client = primary.roles?.workerEnvironmentClient(environmentId);
  if (!client) throw new Error("Choose a normal worker in the authorized environment.");
  return client;
}
export async function stopAgent(
  store: Store,
  primary: T3,
  {
    threadId,
    runId,
    environmentId,
  }: { threadId: string | null; runId: string | null; environmentId?: string },
  request = true,
) {
  if (!threadId || !runId) throw new Error("Choose a verified worker thread and run.");
  // Stopping works on an environment turned off for new work; the run keeps its own connection.
  const t3 = runClient(primary, environmentId);
  const data = await t3.call("t3_thread_read", {
    threadId,
    runLimit: 50,
    limit: 1,
    maxCharsPerItem: 1,
  });
  if (
    !store.get(t3.discoveryKey)?.projects.some((project) => project.id === data.thread.projectId) ||
    store.all("coordinators").some((c) => c.thread_id === threadId)
  )
    throw new Error("Choose a project agent from the running list.");
  const run = data.recentRuns.find((run) => run.runId === runId);
  if (!run) throw new Error("The selected run could not be verified. Refresh its status.");
  if (request)
    store.set(`stopped-run:${runId}`, { requestedAt: new Date().toISOString(), threadId });
  const confirmed = await stopRun(store, t3, { threadId, runId }, request);
  if (confirmed.status === "confirmed")
    rememberStoppedAgent(store, {
      environmentId: t3.connection()?.environmentId,
      threadId,
      runId,
      status: confirmed.runStatus,
      completedAt: new Date().toISOString(),
      startedAt: run.startedAt,
      title: data.thread.title,
      projectId: data.thread.projectId,
      projectTitle: store
        .get(t3.discoveryKey)
        ?.projects.find((project) => project.id === data.thread.projectId)?.title,
      providerInstanceId: data.thread.providerInstanceId,
      driverKind: store
        .get(t3.discoveryKey)
        ?.providers.find(
          (provider) => provider.providerInstanceId === data.thread.providerInstanceId,
        )?.driverKind,
      model: data.thread.model,
    });
  return confirmed;
}
export async function resumeAgent(
  store: Store,
  primary: T3,
  { threadId, runId, environmentId }: { threadId: string; runId: string; environmentId?: string },
) {
  const key = `resume-run:${runId}` as const,
    saved = store.get(key);
  if (saved?.accepted) {
    if (environmentId && saved.environmentId !== environmentId)
      throw new Error("This continuation belongs to another worker environment.");
    return saved.accepted;
  }
  const worker = store
    .get("paused-agents", [])
    .find(
      (agent) =>
        agent.runId === runId &&
        agent.threadId === threadId &&
        agent.stoppedByUser &&
        (!environmentId || agent.environmentId === environmentId),
    );
  // Continuing a stopped run restarts work, so an environment turned off for new work refuses it.
  const t3 = runClient(primary, worker?.environmentId);
  if (primary.roles) primary.roles.forNewWork(t3.connection()?.environmentId);
  if (!worker?.projectId)
    throw new Error("Only a user-stopped, interrupted project run can be continued.");
  if (!saved) {
    const data = await t3.call("t3_thread_read", {
      threadId,
      runLimit: 50,
      limit: 1,
      maxCharsPerItem: 1,
    });
    const run = data.recentRuns.find((run) => run.runId === runId);
    if (
      !stopped.has(run?.status ?? "") ||
      data.thread.activeRunId ||
      data.thread.latestRunId !== runId
    )
      throw new Error(
        "This thread has moved on. Open its current work instead of resuming an old run.",
      );
    store.set(key, {
      environmentId: t3.connection()?.environmentId,
      credentialId: t3.connection()?.credentialId,
      threadId,
      runId,
      clientRequestId: `tot-resume-${createHash("sha256").update(runId).digest("hex").slice(0, 40)}`,
    });
  }
  const intent = store.get(key);
  if (!intent) throw new Error("The exact resume intent is unavailable.");
  if (
    (intent.environmentId && intent.environmentId !== t3.connection()?.environmentId) ||
    (intent.credentialId && intent.credentialId !== t3.connection()?.credentialId)
  )
    throw new Error("Resume acceptance needs reconciliation after a connection change.");
  const accepted = await t3.call("t3_thread_send", {
    threadId,
    mode: "queue",
    clientRequestId: intent.clientRequestId,
    message: `The user requested continuation of interrupted run ${runId}. Continue the same task from its current state and existing edits. Inspect what is already finished; do not restart, relaunch or duplicate the original assignment. Complete only the remaining authorized work and report the result.`,
  });
  store.transaction(() => {
    store.set(key, { ...intent, accepted });
    store.set(
      "paused-agents",
      store.get("paused-agents", []).filter((agent) => agent.runId !== runId),
    );
    for (const work of store.all("work")) {
      const workers = store.get(`workers:${work.id}`, []);
      if (!workers.some((worker) => worker.threadId === threadId && worker.runId === runId))
        continue;
      store.set(
        `workers:${work.id}`,
        workers.map((worker) =>
          worker.runId === runId
            ? {
                ...worker,
                runId: accepted.runId,
                status: accepted.status,
                startedAt: null,
                completedAt: null,
              }
            : worker,
        ),
      );
      store.set(`stop:${work.id}`, null);
      store.set(`continued-workers:${work.id}`, true);
      store.set(`waiting-workers:${work.id}:${work.run_id}`, true);
      store.put("work", { ...work, status: "waiting_for_workers", result: null, error: null });
      const queue = store.get("queue", []);
      const item = queue.find((item) => item.workId === work.id);
      if (item) {
        item.status = "running";
        item.completion = null;
        item.updatedAt = new Date().toISOString();
        store.set("queue", queue);
      }
    }
    store.put("messages", {
      id: `resume:${runId}`,
      project_id: worker.projectId,
      role: "assistant",
      text: `Continuing ${worker.title} in its existing thread.`,
      created_at: new Date().toISOString(),
    });
  });
  return accepted;
}
