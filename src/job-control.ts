import { ownerRequestId } from "./request-owner.ts";
import type { WorkerRecord } from "./shared/settings.ts";
import type { T3 } from "./t3.ts";
import { createHash } from "node:crypto";
import { stopRun } from "./run-stop.ts";
import type { Store } from "./store.ts";
const stopped = new Set(["interrupted", "cancelled"]);
export function rememberStoppedAgent(
  store: Store,
  worker: WorkerRecord,
  stopMode?: "pause" | "stop",
) {
  if (!worker.runId || !stopped.has(worker.status)) return;
  const disposition = store.get(`stopped-run:${worker.runId}`);
  if (disposition && typeof disposition === "object" && disposition.threadId === worker.threadId &&
    disposition.retiredEnvironmentId && disposition.retiredEnvironmentId === worker.environmentId) return;
  const previous = store.get("paused-agents", []);
  const prior = previous.find(
    (agent) =>
      agent.runId === worker.runId &&
      agent.threadId === worker.threadId &&
      agent.environmentId === worker.environmentId,
  );
  const saved = previous.filter((agent) => agent.runId !== worker.runId);
  store.set(
    "paused-agents",
    [
      ...saved,
      {
        ...worker,
        resumable: true,
        stoppedByUser: true,
        stopMode: stopMode ?? prior?.stopMode ?? "stop",
      },
    ].slice(-50),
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
    stopMode,
  }: {
    threadId: string | null;
    runId: string | null;
    environmentId?: string;
    stopMode?: "pause" | "stop";
  },
  request = true,
  assertCurrent = () => {},
) {
  if (!threadId || !runId) throw new Error("Choose a verified worker thread and run.");
  if (stopMode !== undefined && !["pause", "stop"].includes(stopMode))
    throw new Error("Choose pause or stop.");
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
  assertCurrent();
  if (request && !["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(run.status))
    store.set(`stopped-run:${runId}`, {
      requestedAt: new Date().toISOString(),
      threadId,
      stopMode: stopMode ?? "pause",
    });
  if (request && stopMode === "stop" && ["interrupted", "cancelled"].includes(run.status)) {
    const prior = store.get(`stopped-run:${runId}`);
    if (prior && typeof prior === "object" && prior.threadId === threadId && prior.stopMode === "pause")
      store.set(`stopped-run:${runId}`, { ...prior, stopMode: "stop" });
  }
  const confirmed = await stopRun(store, t3, { threadId, runId }, request);
  const intent = store.get(`stopped-run:${runId}`);
  if (confirmed.status === "confirmed")
    rememberStoppedAgent(
      store,
      {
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
      },
      stopMode ?? (intent !== null && typeof intent === "object" ? intent.stopMode : undefined),
    );
  return confirmed;
}
const resumes = new WeakMap<Store, Map<string, ReturnType<typeof resumeAgentOnce>>>();
export function resumeAgent(
  store: Store,
  primary: T3,
  target: { threadId: string; runId: string; environmentId?: string },
  assertCurrent = () => {},
): Promise<Awaited<ReturnType<typeof resumeAgentOnce>>> {
  let pending = resumes.get(store);
  if (!pending) {
    pending = new Map();
    resumes.set(store, pending);
  }
  const key = JSON.stringify([
    target.environmentId ?? primary.connection()?.environmentId,
    target.threadId,
    target.runId,
  ]);
  const existing = pending.get(key);
  if (existing) return existing;
  const operation = resumeAgentOnce(store, primary, target, assertCurrent).finally(() =>
    pending.delete(key),
  );
  pending.set(key, operation);
  return operation;
}
async function resumeAgentOnce(
  store: Store,
  primary: T3,
  { threadId, runId, environmentId }: { threadId: string; runId: string; environmentId?: string },
  assertCurrent = () => {},
) {
  const disposition = store.get(`stopped-run:${runId}`);
  if (disposition && typeof disposition === "object" && disposition.threadId === threadId &&
    disposition.retiredEnvironmentId &&
    disposition.retiredEnvironmentId === (environmentId ?? primary.connection()?.environmentId))
    throw new Error("This paused worker was stopped and cannot be resumed.");
  const key = `resume-run:${runId}` as const,
    saved = store.get(key);
  if (saved && (saved.threadId !== threadId || saved.runId !== runId))
    throw new Error("This continuation belongs to another worker thread.");
  if (saved?.accepted) {
    if (saved.environmentId !== (environmentId ?? primary.connection()?.environmentId))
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
  const tasks = new Set(
    store
      .all("work")
      .filter((work) =>
        store
          .get(`workers:${work.id}`, [])
          .some(
            (agent) =>
              agent.threadId === threadId &&
              (agent.environmentId ?? primary.connection()?.environmentId) ===
                t3.connection()?.environmentId,
          ),
      )
      .map((work) => ownerRequestId(store, work.id)),
  );
  const paused = JSON.stringify(worker),
    stop = store.get(`stopped-run:${runId}`);
  const current = () => {
    assertCurrent();
    if (
      store
        .get("ordered-work")
        ?.items.some(
          (item) =>
            item.workId &&
            tasks.has(ownerRequestId(store, item.workId)) &&
            item.gate !== "continue",
        )
    )
      throw new Error("This task still has a manual hold or pending decision.");
    if (
      JSON.stringify(
        store
          .get("paused-agents", [])
          .find(
            (agent) =>
              agent.runId === runId &&
              agent.threadId === threadId &&
              agent.environmentId === worker.environmentId,
          ),
      ) !== paused ||
      JSON.stringify(store.get(`stopped-run:${runId}`)) !== JSON.stringify(stop)
    )
      throw new Error("The pause changed while preparing this continuation.");
  };
  current();
  const owned = t3.connection()?.owner === "tot";
  if (!saved) {
    if (!owned) {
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
    }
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
  current();
  const accepted = await t3.call("t3_thread_send", {
    threadId,
    ...(owned ? { resumeRunId: runId } : {}),
    mode: owned ? "auto" : "queue",
    clientRequestId: intent.clientRequestId,
    message: `The user requested continuation of interrupted run ${runId}. Continue the same task from its current state and existing edits. Inspect what is already finished; do not restart, relaunch or duplicate the original assignment. Complete only the remaining authorized work and report the result.`,
  });
  store.transaction(() => {
    store.set(key, { ...intent, accepted });
    recordAgentResume(
      store,
      { threadId, environmentId: t3.connection()?.environmentId, pausedEnvironmentId: worker.environmentId },
      runId,
      accepted,
      stop,
    );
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

/** Move a resumed worker's accepted task to its confirmed next run in the same thread. */
export function recordAgentResume(
  store: Store,
  { threadId, environmentId, pausedEnvironmentId }: {
    threadId: string;
    environmentId?: string;
    pausedEnvironmentId?: string;
  },
  runId: string,
  accepted: { runId: string; status: string },
  stop: unknown,
  modelSelection?: WorkerRecord["modelSelection"],
) {
  store.set(
    "paused-agents",
    store
      .get("paused-agents", [])
      .filter(
        (agent) =>
          agent.runId !== runId ||
          agent.threadId !== threadId ||
          agent.environmentId !== pausedEnvironmentId,
      ),
  );
  for (const work of store.all("work")) {
    const workers = store.get(`workers:${work.id}`, []);
    if (
      !workers.some(
        (worker) =>
          worker.threadId === threadId &&
          worker.runId === runId &&
          worker.environmentId === environmentId,
      )
    )
      continue;
    store.set(
      `workers:${work.id}`,
      workers.map((worker) =>
        worker.runId === runId &&
        worker.threadId === threadId &&
        worker.environmentId === environmentId
          ? {
              ...worker,
              runId: accepted.runId,
              status: accepted.status,
              startedAt: null,
              completedAt: null,
              ...(modelSelection ? { modelSelection } : {}),
            }
          : worker,
      ),
    );
    if (stop && JSON.stringify(store.get(`stopped-run:${runId}`)) === JSON.stringify(stop))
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
}

/** The assistant uses the same exact-run controls as the desktop, with fresh user authority. */
export async function controlAgent(
  store: Store,
  primary: T3,
  sourceWorkId: string,
  input: {
    action: "pause" | "stop" | "resume";
    threadId: string;
    runId: string;
    environmentId?: string;
    evidence: string;
  },
  assertCurrent = () => {},
) {
  let source = store.all("work", "id=?", sourceWorkId)[0];
  const current = store.get(`work-source:${sourceWorkId}`);
  if (
    current?.backend === "tot-t3" &&
    source?.run_id &&
    store.get(`provider-input:${sourceWorkId}`)?.kind === "user" &&
    typeof input.evidence === "string" &&
    input.evidence.trim() &&
    !source.request.includes(input.evidence)
  ) {
    const sibling = store.all("work", "run_id=?", source.run_id).find((work) => {
      const origin = store.get(`work-source:${work.id}`);
      return (
        work.request.includes(input.evidence) &&
        store.get(`provider-input:${work.id}`)?.kind === "user" &&
        !store.get(`stop:${work.id}`) &&
        origin?.backend === "tot-t3" &&
        origin.sessionId === current.sessionId &&
        origin.epoch === current.epoch &&
        origin.threadId === current.threadId &&
        origin.environmentId === current.environmentId
      );
    });
    if (sibling) {
      source = sibling;
      sourceWorkId = sibling.id;
    }
  }
  if (
    !["pause", "stop", "resume"].includes(input.action) ||
    store.get(`provider-input:${sourceWorkId}`)?.kind !== "user" ||
    store.get(`work-kind:${sourceWorkId}`)?.endsWith("control") ||
    typeof input.evidence !== "string" ||
    !input.evidence.trim() ||
    !source?.request.includes(input.evidence)
  )
    throw new Error("Agent controls require the current user's instruction for this exact worker.");
  const environmentId = input.environmentId ?? primary.connection()?.environmentId;
  const resumed = input.action === "resume" ? store.get(`resume-run:${input.runId}`) : null;
  const owned = store
    .all("work")
    .some((work) =>
      store
        .get(`workers:${work.id}`, [])
        .some(
          (worker) =>
            worker.threadId === input.threadId &&
            (worker.runId === input.runId ||
              (resumed?.threadId === input.threadId &&
                resumed.environmentId === environmentId &&
                resumed.accepted?.runId === worker.runId)) &&
            (worker.environmentId ?? primary.connection()?.environmentId) === environmentId,
        ),
    );
  if (!owned) throw new Error("Choose an exact Tot-owned worker thread, run and environment.");
  if (input.action === "resume") {
    const tasks = new Set(
      store
        .all("work")
        .filter((work) =>
          store
            .get(`workers:${work.id}`, [])
            .some(
              (worker) =>
                worker.threadId === input.threadId &&
                (worker.environmentId ?? primary.connection()?.environmentId) === environmentId,
            ),
        )
        .map((work) => ownerRequestId(store, work.id)),
    );
    if (
      store
        .get("ordered-work")
        ?.items.some(
          (item) =>
            item.workId &&
            tasks.has(ownerRequestId(store, item.workId)) &&
            item.gate !== "continue",
        )
    )
      throw new Error(
        "This task still has a manual hold or pending decision. Reconcile that exact task gate before resuming its worker.",
      );
  }
  assertCurrent();
  return input.action === "resume"
    ? resumeAgent(store, primary, { ...input, environmentId }, assertCurrent)
    : stopAgent(
        store,
        primary,
        { ...input, environmentId, stopMode: input.action },
        true,
        assertCurrent,
      );
}
