import { createHash, randomUUID } from "node:crypto";
import { actingFor, bindActingFor } from "../acting-for.ts";
import { mergeRetained } from "../accepted-runs.ts";
import { normalizeModelSelection } from "../model-options.ts";
import { ownerRequestId } from "../request-owner.ts";
import { isRecord } from "../shared/json.ts";
import { terminalRunStatuses } from "../shared/live-thread.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import { rememberStoppedAgent, recordAgentResume } from "../job-control.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { pendingPhotos } from "../photos.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { coordinatorEvent, nativeModelSelection, rootProviderFailure, type ChatProjection, type ChatRun, type ChatThread } from "./contracts.ts";
import { recordedEffort } from "../shared/reasoning-effort.ts";

/** A new targeted cleanup may dispose of the exact previously paused owner. */
export function pausedForDiscard(
  stop: unknown,
  worker: { id: string; status: string; activeRunId?: string | null; pendingRuntimeRequest?: unknown },
  originId?: string,
  selectedOwner?: string,
) {
  return Boolean(originId && isRecord(stop) && stop.stopMode === "pause" &&
    stop.threadId === worker.id && (stop.pauseOriginId === originId || selectedOwner === worker.id) &&
    Array.isArray(stop.pausedQueueRunIds) && stop.pausedQueueRunIds.length === 0 &&
    !worker.activeRunId && !worker.pendingRuntimeRequest &&
    ["interrupted", "cancelled"].includes(worker.status));
}

/** A server-delivered handoff identifies the subject when several old pauses remain on the roster. */
export function discardWorkerCandidates(
  workers: readonly { threadId: string; status: string }[],
  projection: ChatProjection,
  inputId: string,
) {
  const inputs = projection.messages.filter((message) =>
    message.threadId === projection.thread.id && message.role === "user");
  const index = inputs.findIndex((message) => message.id === inputId);
  let priorIndex = index - 1;
  // Repeating the same cleanup after an update still refers to the preceding handoff.
  while (priorIndex >= 0 && inputs[priorIndex]!.createdBy === "user" &&
    inputs[priorIndex]!.text === inputs[index]!.text) priorIndex--;
  const prior = inputs[priorIndex];
  const handoff = prior?.createdBy === "agent" && prior.creationSource === "server" && prior.delegatedCompletion;
  if (handoff && handoff.taskIds.length === 1 && workers.every((worker) => worker.status === "paused")) {
    const task = projection.subagents.find((item) => item.id === handoff.taskIds[0] &&
      item.threadId === projection.thread.id && item.runId === handoff.parentRunId && item.origin === "app_owned");
    if (task?.childThreadId && workers.some((worker) => worker.threadId === task.childThreadId))
      return [task.childThreadId];
  }
  return workers.map((worker) => worker.threadId);
}

export const projectWorkerControlTool: McpTool = {
  name: "tot_worker_control",
  description:
    "Read the exact worker thread and run before changing it. When an assigned worker hits a usage limit, use wait-for-reset to continue the same authorized work with the same provider at its verified reset. This needs no scheduling request or new approval. If there is no reset, offer a provider switch and wait for the user to choose. For provider, model, pause or other changes, pass the user's exact words as evidence. For handoffs use the verified original user excerpt, not the rewritten brief. An ordinary follow-up steers the active worker without queueing. An explicit model change hands off the same worker only when necessary. Include the message, stable clientRequestId and modelSelection {instanceId, model, options?} when applicable. Check the receipt.",
  inputSchema: {
    type: "object",
    properties: {
      action: { enum: ["list", "read", "wait-for-reset", "pause", "set-model", "resume", "follow-up"] },
      environmentId: { type: "string" },
      projectId: { type: "string" },
      threadId: { type: "string" },
      runId: { type: "string" },
      modelSelection: {
        type: "object",
        description: "Exact provider instance and model. Include the model's advertised reasoning effort in options when the user requests it.",
      },
      message: { type: "string" },
      mode: { enum: ["auto", "steer", "restart"] },
      clientRequestId: { type: "string" },
      evidence: { type: "string" },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export function workerControlEvidence(text: string | undefined, evidence: unknown) {
  if (typeof evidence !== "string" || !evidence.trim() || !text?.includes(evidence.trim()))
    throw new Error("Changing a worker needs the current user's exact instruction.");
}

async function waitForWorkerPause(chat: T3ChatCoordinator, threadId: string, runId: string) {
  const subscription = new AbortController();
  let terminal: ChatRun | undefined;
  const observe = (run: ChatRun | undefined) => {
    if (run?.id !== runId || !terminalRunStatuses.has(run.status)) return;
    terminal = run;
    subscription.abort();
  };
  await chat.rpc.request("orchestration.subscribeThread", { threadId }, {
    signal: AbortSignal.any([subscription.signal, AbortSignal.timeout(20000)]),
    onItem: (item) => {
      if (item.kind === "snapshot") observe(item.projection.runs.find((run) => run.id === runId));
      else if (item.kind === "event") {
        const event = coordinatorEvent(item.event);
        if (event?.type === "run.updated") observe(event.payload);
      }
    },
  }).catch((error) => {
    if (!terminal) throw new Error("The worker pause is still unconfirmed. Retry the same effort change.", { cause: error });
  });
  return terminal;
}

function workerOwner(
  chat: T3ChatCoordinator,
  environmentId: string,
  thread: Pick<
    ChatThread,
    "id" | "projectId" | "lineage" | "archivedAt" | "deletedAt" | "settledAt" | "settledOverride"
  >,
  runId: string | null,
  botThreadId?: string,
) {
  const { store } = chat;
  const target = { environmentId, threadId: thread.id };
  const owner = (runId ? actingFor(store, { ...target, runId }) : null) ?? actingFor(store, target);
  const parent = thread.lineage.parentThreadId;
  if (
    thread.archivedAt ||
    thread.deletedAt ||
    thread.settledAt ||
    thread.settledOverride === "settled" ||
    owner?.projectId !== thread.projectId ||
    store.get(`closed-worker:${environmentId}:${thread.id}`) ||
    (botThreadId !== undefined && parent !== botThreadId)
  )
    return null;
  if (!parent) return owner?.route === "worker" ? owner : null;
  const bot = chat.actAs?.threadOwner(parent);
  return thread.lineage.relationshipToParent === "subagent" &&
    bot?.projectBot &&
    bot.projectId === thread.projectId &&
    owner?.route === "child"
    ? owner
    : null;
}

export async function controlProjectWorker(
  chat: T3ChatCoordinator,
  input: unknown,
  assertCurrent = () => {},
  botThreadId?: string,
  pauseOriginId?: string,
  attachmentAccess?: { deviceId: string | null },
) {
  if (!isRecord(input)) throw new Error("Choose a supported worker action.");
  const { action, threadId, runId } = input;
  const photoIds = input.photos;
  if (photoIds !== undefined && (
    !attachmentAccess || action !== "follow-up" || input.mode !== "steer" ||
    input.modelSelection !== undefined || !Array.isArray(photoIds) || !photoIds.length
  )) throw new Error("Attachments can only go to the exact worker run you are following up with.");
  const exactControl = action === "cancel-queued" || action === "stop";
  if (exactControl ? botThreadId !== undefined :
    !["list", "read", "wait-for-reset", "pause", "set-model", "resume", "follow-up"].includes(String(action)))
    throw new Error("Choose a supported worker action.");
  const { store, rpc } = chat;
  const session = chat.requireSession();
  const { environmentId } = session;
  const current = () => {
    assertCurrent();
    if (
      chat.session()?.id !== session.id || chat.session()?.epoch !== session.epoch ||
      rpc.runtime().environmentId !== environmentId ||
      ((exactControl || input.environmentId != null) && input.environmentId !== environmentId)
    )
      throw new Error("Choose a worker on the current Tot host.");
  };
  current();
  if (action === "list") {
    const { threads } = await rpc.shellSnapshot();
    current();
    const workers = threads.flatMap((thread) => {
      if (input.projectId != null && input.projectId !== thread.projectId) return [];
      const id = thread.activeRunId ?? thread.latestRunId;
      if ((!id && !thread.heldQueueCount) || !workerOwner(chat, environmentId, thread, id, botThreadId)) return [];
      const stop = id ? store.get(`stopped-run:${id}`) : null;
      const paused =
        typeof stop === "object" && stop?.threadId === thread.id && stop.stopMode === "pause";
      const status = thread.activityRunStatus ?? thread.status;
      if (
        !thread.activeRunId &&
        thread.status !== "queued" &&
        !thread.heldQueueCount &&
        !(paused && ["interrupted", "cancelled"].includes(status))
      )
        return [];
      return [
        {
          threadId: thread.id,
          runId: id,
          title: thread.title,
          projectId: thread.projectId,
          status: paused ? (thread.activeRunId ? "pausing" : "paused")
            : thread.heldQueueCount && (status === "idle" || terminalRunStatuses.has(status)) ? "queued" : status,
          ...(thread.heldQueueCount ? { heldQueueCount: thread.heldQueueCount } : {}),
          modelSelection: thread.modelSelection,
        },
      ];
    });
    return { environmentId, status: "listed", workers };
  }
  if (typeof threadId !== "string" || !threadId || threadId.length > 1000)
    throw new Error("Choose an exact Tot worker thread.");
  const projection = await rpc.request("orchestration.getThreadProjection", { threadId });
  current();
  const { thread, runs } = projection;
  const activeRun = runs.findLast((item) => item.status !== "queued" && !terminalRunStatuses.has(item.status));
  const run = activeRun ??
    runs.findLast((item) => item.status !== "queued" && !(item.status === "cancelled" && item.queueHeld)) ??
    runs.at(-1);
  const target = { environmentId, threadId };
  const owner = run && workerOwner(chat, environmentId, thread, run.id, botThreadId);
  if (thread.id !== threadId || !owner || !run)
    throw new Error("Choose a live, queued or paused worker in this Tot project.");
  const stop = store.get(`stopped-run:${run.id}`);
  const paused =
    typeof stop === "object" && stop?.threadId === threadId && stop.stopMode === "pause";
  const active = run.status !== "queued" && !terminalRunStatuses.has(run.status);
  const interrupted = ["interrupted", "cancelled"].includes(run.status);
  const queue = runs
    .filter((item) => item.status === "queued")
    .sort((left, right) => (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal))
    .map((item) => {
      const message = projection.messages.find((candidate) => candidate.id === item.userMessageId);
      return {
        runId: item.id,
        held: item.queueHeld === true,
        ordinal: item.ordinal,
        summary: message?.text?.trim().split("\n", 1)[0]?.slice(0, 160),
        canCancel: Boolean(message && !message.delegatedCompletion),
        modelSelection: item.modelSelection,
      };
    });
  const failure = run.status === "failed" ? rootProviderFailure(projection, run) : null;
  const resetAt = failure?.class === "usage_limit" ? failure.resetAt : null;
  const recovery = thread.limitRecovery?.runId === run.id ? thread.limitRecovery : null;
  const view = {
    ...target,
    runId: run.id,
    supportsExactControl: true,
    status: paused && active ? "pausing" : paused && interrupted ? "paused" : run.status,
    modelSelection: thread.modelSelection,
    ...(failure?.class === "usage_limit" ? { usageLimit: { resetAt, autoResume: recovery?.autoResume === true } } : {}),
    ...(queue.length ? { queue } : {}),
  };
  if (action === "read") return view;
  if (typeof runId !== "string" || !runId) throw new Error("Choose the exact worker run.");

  if (action === "cancel-queued") {
    const selected = queue.find((item) => item.runId === runId);
    if (!selected) throw new Error("That run is no longer queued. Refresh the worker.");
    if (!selected.canCancel)
      throw new Error("This run is not an independently cancellable queued message.");
    const commandId = "tot-worker-cancel-queued:" +
      createHash("sha256").update(JSON.stringify([environmentId, threadId, runId])).digest("hex");
    current();
    // This native command rechecks the exact run is still queued under the thread lock.
    const dispatch = await chat.command({ type: "queued-run.cancel", commandId, threadId, runId })
      .then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }));
    const latest = await rpc.request("orchestration.getThreadProjection", { threadId });
    current();
    const cancelled = latest.thread.id === threadId &&
      latest.runs.some((item) => item.id === runId && item.status === "cancelled");
    if (!cancelled && !dispatch.ok) throw dispatch.error;
    chat.notify(["agents", "work"]);
    return { ...target, runId, status: cancelled ? "confirmed" as const : "pending" as const };
  }

  if (action === "stop") {
    if (run.id !== runId || activeRun || !interrupted || (!paused &&
      !(isRecord(stop) && stop.threadId === threadId && stop.stopMode === "stop")))
      throw new Error("That run is no longer the worker’s paused run. Refresh the worker.");
    current();
    // A paused run is already terminal in the runner. Change its exact Tot disposition,
    // also dropping the resumable record without touching its held queue or history.
    store.set(`stopped-run:${runId}`, {
      ...(isRecord(stop) ? stop : {}), threadId, stopMode: "stop", retiredEnvironmentId: environmentId,
    });
    const saved = store.get("paused-agents", []);
    const remaining = saved.filter((item) =>
      item.threadId !== threadId || item.runId !== runId || item.environmentId !== environmentId);
    if (remaining.length !== saved.length) store.set("paused-agents", remaining);
    chat.notify(["agents", "work"]);
    return { ...target, runId, status: "confirmed" as const };
  }

  if (action === "wait-for-reset") {
    if (
      run.id !== runId || stop || owner.stopped ||
      continuationGate(store, owner.originId) ||
      (owner.taskId && continuationGate(store, owner.taskId)) ||
      queue.some((item) => item.held) ||
      projection.runtimeRequests.some((request) => request.status === "pending") ||
      input.modelSelection !== undefined
    )
      throw new Error("The worker changed, is on hold or has a pending decision.");
    const resetMs = Date.parse(resetAt ?? "");
    const failedMs = Date.parse(run.completedAt ?? run.requestedAt);
    if (!resetAt || !Number.isFinite(failedMs) || !(resetMs > failedMs))
      return { ...view, status: "reset-unavailable" as const };
    if (recovery?.autoResume === false)
      return { ...view, status: "recovery-disabled" as const };
    if (recovery?.resetAt !== resetAt || recovery?.autoResume !== true) {
      current();
      await chat.command({
        type: "thread.metadata.update",
        commandId: `tot-project-worker-limit:${threadId}:${runId}:${resetMs}`,
        threadId,
        limitRecovery: { runId, resetAt, autoResume: true },
      });
      chat.notify(["agents", "work"]);
    }
    return { ...view, status: "waiting-for-reset" as const, usageLimit: { resetAt, autoResume: true } };
  }

  const commandKey = createHash("sha256")
    .update(JSON.stringify([
      environmentId, threadId, runId,
      input.clientRequestId ?? (action === "set-model" ? input.modelSelection : null),
    ]))
    .digest("hex");
  const followupKey = `worker-follow-up:${commandKey}` as const;
  const deliveryMode = input.mode ?? "auto";
  if (
    action === "follow-up" &&
    deliveryMode !== "auto" &&
    deliveryMode !== "steer" &&
    deliveryMode !== "restart"
  )
    throw new Error("Choose auto, steer or restart for this follow-up.");
  const request = JSON.stringify([
    input.message, input.modelSelection, deliveryMode,
    ...(photoIds === undefined ? [] : [session.id, session.epoch, attachmentAccess!.deviceId, photoIds]),
  ]);
  const followupCommand = `tot-worker-follow-up:${commandKey}`;
  const intakeKey = `worker-attachment-intake:${followupCommand}` as const;
  const intake = store.get(intakeKey);
  if (intake && intake.identity !== request)
    throw new Error("This follow-up ID already belongs to a different message or attachment list.");
  const followup = action === "follow-up" || action === "set-model" ? store.get(followupKey) : null;
  if (followup) {
    if (followup.input !== request && (photoIds !== undefined || deliveryMode !== "auto" || followup.input !== JSON.stringify([input.message, input.modelSelection])))
      throw new Error("This follow-up ID already belongs to another message.");
    return followup.accepted;
  }
  const resumeKey = `resume-run:${runId}` as const;
  const resumed = action === "resume" ? store.get(resumeKey) : null;
  if (
    resumed?.accepted &&
    resumed.environmentId === environmentId &&
    resumed.threadId === threadId &&
    (run.id === runId || run.id === resumed.accepted.runId)
  )
    return resumed.accepted;
  const replay =
    (action === "follow-up" || action === "set-model") &&
    projection.messages.some((message) => message.id === followupCommand);
  if (run.id !== runId && !replay)
    throw new Error("The worker moved to another run. Read its current state.");
  if (owner.stopped) throw new Error("The user stopped this worker's original request.");
  if (
    !replay &&
    (run.status === "queued" ||
      (action === "follow-up" && !active && !paused && queue.length && !queue.some((item) => item.held)))
  )
    throw new Error("The worker already has queued work. Read its state again after that work starts.");
  if (projection.runtimeRequests.some((request) => request.status === "pending"))
    throw new Error("The worker has a pending decision.");
  const savedModel = nativeModelSelection(thread.modelSelection);

  const requestedModel =
    input.modelSelection === undefined
      ? undefined
      : (() => {
          const catalog = chat.composerCatalog();
          const modelSelection = normalizeModelSelection(input.modelSelection, catalog);
          const provider = catalog?.providers.find(
            (item) => item.providerInstanceId === modelSelection.instanceId,
          );
          if (!provider?.canRunChildTask) throw new Error("Choose an available worker model.");
          return modelSelection;
        })();

  const originalRun = runs.find((item) => item.id === runId);
  const originalSelection = originalRun && nativeModelSelection(originalRun.modelSelection);
  const originalStop = store.get(`stopped-run:${runId}`);
  const ownsEffortPause =
    typeof originalStop === "object" && originalStop?.effortChangeId === commandKey &&
    originalStop.threadId === threadId && originalStop.stopMode === "pause";
  const nextEffort = requestedModel && recordedEffort(requestedModel.options);
  const effortHandoff = Boolean(
    (active || ownsEffortPause || replay) &&
    (action === "set-model" || (action === "follow-up" && deliveryMode === "restart")) &&
    nextEffort && requestedModel?.instanceId === originalSelection?.instanceId &&
    requestedModel?.model === originalSelection?.model &&
    nextEffort !== recordedEffort(originalSelection?.options),
  );

  const changesActiveModel =
    requestedModel !== undefined && originalSelection !== undefined && (active || replay) &&
    (requestedModel.instanceId !== originalSelection.instanceId ||
      requestedModel.model !== originalSelection.model ||
      JSON.stringify(requestedModel.options) !== JSON.stringify(originalSelection.options));
  const modelOnlyHandoff = action === "set-model" && changesActiveModel && !effortHandoff;
  if (action === "set-model" && !effortHandoff && !modelOnlyHandoff) {
    if (!requestedModel) throw new Error("Choose an available worker model.");
    current();
    await chat.command({
      type: "thread.model-selection.set",
      commandId: `tot-worker-model:${commandKey}:${randomUUID()}`,
      threadId,
      modelSelection: requestedModel,
    });
    return { ...view, modelSelection: requestedModel };
  }
  if (action === "pause") {
    if (!active && !(paused && interrupted)) throw new Error("This run already finished.");
    if (stop && !paused) throw new Error("This worker already has a stop request.");
    if (active) {
      current();
      store.set(`stopped-run:${runId}`, {
        threadId,
        stopMode: "pause",
        pauseOriginId: queue.length ? undefined : paused ? stop.pauseOriginId : pauseOriginId,
        requestedAt: paused ? stop.requestedAt : new Date().toISOString(),
        pausedQueueRunIds: paused
          ? stop.pausedQueueRunIds
          : queue.filter((item) => !item.held).map((item) => item.runId),
      });
      await chat.command({
        type: "run.interrupt",
        commandId: `tot-worker-pause:${commandKey}`,
        threadId,
        runId,
        holdQueue: true,
        reason: "User paused this worker in Tot.",
      });
    }
    const snapshot = active
      ? await rpc.request("orchestration.getThreadProjection", { threadId })
      : projection;
    const result = snapshot.runs.find((item) => item.id === runId);
    const confirmed = result && ["interrupted", "cancelled"].includes(result.status);
    if (result && confirmed)
      rememberStoppedAgent(
        store,
        {
          ...target,
          runId,
          projectId: thread.projectId,
          title: thread.title,
          status: result.status,
          providerInstanceId: savedModel.instanceId,
          model: savedModel.model,
          startedAt: result.startedAt,
          completedAt: result.completedAt,
        },
        "pause",
      );
    chat.notify(["agents", "work"]);
    return {
      ...view,
      status: confirmed ? "paused" : result?.status === "completed" ? "completed" : "pausing",
    };
  }

  if (action === "resume" && (!paused || !interrupted))
    throw new Error("Wait for the exact paused run before resuming.");
  if ((action === "follow-up" || modelOnlyHandoff) && !replay && !effortHandoff &&
      (stop || interrupted || queue.some((item) => item.held)))
    throw new Error(
      "This worker is paused, stopped or has held messages. Resolve that before sending a follow-up.",
    );
  const message = modelOnlyHandoff
    ? "Continue the current assignment in this checkout. Carry over the progress and constraints and finish the remaining work."
    : typeof input.message === "string" ? input.message.trim() : "";
  if (
    action === "follow-up" &&
    ((!message && photoIds === undefined) || typeof input.clientRequestId !== "string" ||
      !input.clientRequestId.trim() || (photoIds !== undefined && input.clientRequestId.length > 256))
  )
    throw new Error("A follow-up needs text or attachments and a stable clientRequestId.");
  if (
    store
      .get("ordered-work")
      ?.items.some(
        (item) =>
          item.workId &&
          ownerRequestId(store, item.workId) ===
            (owner.taskId ?? ownerRequestId(store, owner.originId)) &&
          item.gate !== "continue",
      )
  )
    throw new Error("This request is still on hold.");
  if (effortHandoff && requestedModel && !replay) {
    if ((stop || interrupted) && !ownsEffortPause)
      throw new Error("This worker already has a stop or pause request.");
    if (!ownsEffortPause) {
      store.set(`stopped-run:${runId}`, {
        threadId,
        stopMode: "pause",
        effortChangeId: commandKey,
        requestedAt: new Date().toISOString(),
        pausedQueueRunIds: queue.filter((item) => !item.held).map((item) => item.runId),
      });
    }
    if (active) {
      current();
      await chat.command({
        type: "run.interrupt",
        commandId: `tot-worker-effort-pause:${commandKey}`,
        threadId,
        runId,
        holdQueue: true,
        reason: "User changed this worker's reasoning effort in Tot.",
      });
    }
    const snapshot = await rpc.request("orchestration.getThreadProjection", { threadId });
    const observed = snapshot.runs.find((item) => item.id === runId);
    const pausedRun = observed && terminalRunStatuses.has(observed.status)
      ? observed
      : await waitForWorkerPause(chat, threadId, runId);
    if (!pausedRun || !["interrupted", "cancelled"].includes(pausedRun.status))
      throw new Error("The worker finished before the effort change could pause it.");
    const latest = await rpc.request("orchestration.getThreadProjection", { threadId });
    const pause = store.get(`stopped-run:${runId}`);
    current();
    if (latest.thread.id !== threadId || latest.runs.findLast((item) => item.status !== "queued")?.id !== runId ||
        workerOwner(chat, environmentId, latest.thread, runId, botThreadId)?.stopped !== false ||
        typeof pause !== "object" || pause?.stopMode !== "pause" || pause.effortChangeId !== commandKey ||
        latest.runtimeRequests.some((request) => request.status === "pending"))
      throw new Error("The worker changed while pausing. Read its current state before continuing.");
    rememberStoppedAgent(store, {
      ...target,
      runId,
      projectId: thread.projectId,
      title: thread.title,
      status: pausedRun.status,
      providerInstanceId: savedModel.instanceId,
      model: savedModel.model,
      startedAt: pausedRun.startedAt,
      completedAt: pausedRun.completedAt,
    }, "pause");
    chat.notify(["agents", "work"]);
    await chat.command({
      type: "thread.model-selection.set",
      commandId: `tot-worker-effort-model:${commandKey}`,
      threadId,
      modelSelection: requestedModel,
    });
  }
  current();
  const effortPause = effortHandoff ? store.get(`stopped-run:${runId}`) : null;
  if (effortHandoff && (
    typeof effortPause !== "object" || effortPause?.stopMode !== "pause" ||
    effortPause.effortChangeId !== commandKey ||
    workerOwner(chat, environmentId, thread, runId, botThreadId)?.stopped !== false
  )) throw new Error("The worker pause changed before it could continue.");
  const commandId = action === "resume" ? `tot-worker-resume:${commandKey}` : followupCommand;
  if (action === "follow-up" && deliveryMode === "steer" && requestedModel && changesActiveModel)
    throw new Error("Steering keeps the active model. Use a handoff to apply the new selection now.");
  const handoff = modelOnlyHandoff ||
    (action === "follow-up" && !effortHandoff &&
      (deliveryMode === "restart" || changesActiveModel));
  if (handoff && (!requestedModel || (!active && !replay)))
    throw new Error("Choose a new model or effort for the exact active worker run.");
  const resumeWorker = action === "resume" || effortHandoff;
  const mode = handoff ? "restart" : resumeWorker ? "auto" : photoIds !== undefined ? "steer" : "steer_or_start";
  const attachments: NonNullable<ChatMessage["attachments"]> = [];
  if (photoIds !== undefined) {
    if (!active && !replay) throw new Error("That worker run finished. No attachments were sent.");
    current();
    const photos = store.transaction(() => {
      const saved = store.get(intakeKey);
      if (saved) {
        if (saved.identity !== request) throw new Error("This follow-up's attachment list changed.");
        return (photoIds as string[]).map((id) => {
          const photo = store.get(`photo:${id}`);
          if (!photo || photo.claimed !== commandId) throw new Error("The saved attachment binding changed.");
          return photo;
        });
      }
      const picked = pendingPhotos(store, photoIds, null, session.id);
      if (picked.some((photo) => photo.uploadedByDeviceId !== attachmentAccess!.deviceId))
        throw new Error("These files were uploaded by another device.");
      store.set(intakeKey, { identity: request, threadId, environmentId, clientRequestId: input.clientRequestId as string });
      for (const photo of picked)
        store.set(`photo:${photo.id}`, { ...photo, claimed: commandId });
      return picked;
    });
    for (const photo of photos) {
      current();
      attachments.push(await rpc.upload(photo, session.id, current));
    }
  }
  current();
  const accepted = await rpc.request(
    "orchestration.sendToThread",
    {
      projectId: thread.projectId,
      threadId,
      commandId,
      messageId: commandId,
      text:
        resumeWorker
          ? [
              "Resume the remaining work from the paused run in this checkout. Keep existing changes and the original scope.",
              message,
            ]
              .filter(Boolean)
              .join("\n\n")
          : message,
      mode,
      ...(handoff || photoIds !== undefined ? { targetRunId: runId } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(requestedModel ? { modelSelection: requestedModel } : {}),
      ...(!attachmentAccess && thread.lineage.parentThreadId ? { senderThreadId: thread.lineage.parentThreadId } : {}),
      ...(resumeWorker
        ? {
            resumeRunId: runId,
            resumeQueuedRunIds: effortHandoff
              ? ((typeof effortPause === "object" && effortPause?.pausedQueueRunIds) || [])
              : paused ? (stop.pausedQueueRunIds ?? []) : [],
          }
        : {}),
    },
    { mutation: true },
  );
  if (accepted.threadId !== threadId || accepted.messageId !== commandId ||
    (photoIds !== undefined && (accepted.runId !== runId || accepted.delivery !== "steered")))
    throw new Error("The worker continuation could not be verified.");
  store.transaction(() => {
    if (action === "resume") {
      store.set(resumeKey, { ...target, runId, clientRequestId: commandId, accepted });
    } else {
      store.set(followupKey, { input: request, accepted });
    }
    bindActingFor(store, {
      ...owner,
      runId: accepted.runId,
      dispatch: commandId,
      boundAt: undefined,
    });
    if (owner.route === "worker" && accepted.runId !== runId) {
      for (const work of store.all("work")) {
        const prior = store
          .get(`workers:${work.id}`, [])
          .filter(
            (item) =>
              item.environmentId === environmentId &&
              item.threadId === threadId &&
              item.runId === runId,
          );
        if (prior.length)
          store.set(
            `accepted-runs:${work.id}`,
            mergeRetained(store.get(`accepted-runs:${work.id}`, []), prior),
          );
      }
    }
    if (resumeWorker || (owner.route === "worker" && accepted.runId !== runId))
      recordAgentResume(
        store,
        { ...target, pausedEnvironmentId: environmentId },
        runId,
        accepted,
        effortPause ?? stop,
        requestedModel ?? savedModel,
      );
  });
  chat.notify(["agents", "work"]);
  return accepted;
}
