import { resumeWorkerAssignment } from "../../backend/packages/shared/src/totOutcome.ts";
import { idleThreadDeletionBlock } from "../../backend/packages/shared/src/idleThreadDeletion.ts";
import { isProjectWorkerThread, isSupersededWorkerQuestion } from "../../backend/packages/shared/src/projectWorkerQuestion.ts";
import { realpath } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { actingFor, bindActingFor } from "../acting-for.ts";
import { mergeRetained } from "../accepted-runs.ts";
import { normalizeModelSelection } from "../model-options.ts";
import { workerDeleteCleanupKey } from "../managed-worktree-cleanup.ts";
import { ownerRequestId } from "../request-owner.ts";
import { isRecord } from "../shared/json.ts";
import { terminalRunStatuses } from "../shared/live-thread.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import { rememberStoppedAgent, recordAgentResume } from "../job-control.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { projectRecoveryOwner, recoveryRunIds } from "./project-limit-recovery.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { awaitingStartupSteer, coordinatorEvent, latestExecutedRun, nativeModelSelection, rootProviderFailure, missingWorktreePath, type ChatMessage, type ChatProjection, type ChatRun, type ChatThread } from "./contracts.ts";
import { recordedEffort } from "../shared/reasoning-effort.ts";
import { nativeSettlementState } from "./thread-settlement.ts";
import { projectDecisionRunId } from "./project-reset-authority.ts";

function workerFollowupKey(environmentId: string, threadId: string, runId: string, requestIdentity: unknown) {
  return createHash("sha256").update(JSON.stringify([environmentId, threadId, runId, requestIdentity])).digest("hex");
}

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
    "Read the exact worker thread and run before changing it. Use follow-up for remaining work on a completed run in a still-open thread. Resume is for a paused run or a usage limit. After a failed run, use follow-up with the requested model to continue in one call. Settle moves a finished or paused worker to read-only history without resuming or deleting it. A settled run is read-only. Eligible project workers automatically wait for a verified reset. Read the exact run before reporting its recovery state. Use wait-for-reset only to schedule an explicitly requested retry that is not already armed. A reset that the provider did not report is unknown. For a different model use set-model on the same limited worker and run to continue its assignment with thread history. After an update, use follow-up without evidence on the completed restart run in its own handoff to finish the same assignment. This sends a fixed recovery instruction. For provider, model, pause or other changes, pass the user's exact words as evidence. For handoffs use the verified original user excerpt, not the rewritten brief. An ordinary follow-up steers when supported or queues on the same worker. An explicit model change hands off the same worker only when necessary. Include the message, stable clientRequestId and modelSelection {instanceId, model, options?} when applicable. Check the receipt.",
  inputSchema: {
    type: "object",
    properties: {
      action: { enum: ["list", "read", "wait-for-reset", "pause", "settle", "set-model", "resume", "follow-up"] },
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

export function workerOwner(
  chat: T3ChatCoordinator,
  environmentId: string,
  thread: Pick<
    ChatThread,
    "id" | "projectId" | "lineage" | "archivedAt" | "deletedAt" | "settledAt" | "settledOverride"
  >,
  runId: string | null,
  botThreadId?: string,
  inspectSettled = false,
  runs: readonly ChatRun[] = [],
) {
  const { store } = chat;
  const target = { environmentId, threadId: thread.id };
  const owner = runId
    ? projectRecoveryOwner(store, environmentId, thread.id, recoveryRunIds(runs, runId))
    : actingFor(store, target);
  const parent = thread.lineage.parentThreadId;
  if (
    thread.archivedAt ||
    thread.deletedAt ||
    (!inspectSettled && (thread.settledAt || thread.settledOverride === "settled")) ||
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

export async function projectWorkerQuestions(
  chat: T3ChatCoordinator,
  environmentId: string,
  threadId: string,
) {
  const { store, rpc } = chat;
  const session = chat.session();
  if (!session || session.environmentId !== environmentId || rpc.runtime().environmentId !== environmentId ||
      actingFor(store, { environmentId, threadId })?.route !== "child")
    return null;
  const projection = await rpc.request("orchestration.getThreadProjection", { threadId });
  if (chat.session()?.id !== session.id || chat.session()?.epoch !== session.epoch ||
      rpc.runtime().environmentId !== environmentId || projection.thread.id !== threadId)
    return null;
  const run = projection.runs.findLast((candidate) => candidate.status !== "queued" && !candidate.promotedToRunId);
  const owner = run && workerOwner(chat, environmentId, projection.thread, run.id, undefined, false, projection.runs);
  if (!run || !owner || owner.route !== "child" || owner.stopped ||
      store.get(`stopped-run:${run.id}`) || continuationGate(store, owner.originId) ||
      (owner.taskId && continuationGate(store, owner.taskId)) ||
      projection.runs.some((candidate) => candidate.status === "queued" && candidate.queueHeld))
    return null;
  const project = store.get("discovery")?.projects.find((p) => p.id === owner.projectId);
  if (!project) return null;
  return {
    projectId: project.id,
    projectTitle: project.title,
    title: projection.thread.title,
    runId: run.id,
    requestIds: projection.runtimeRequests.filter((request) =>
      request.kind === "user_input" && request.status === "pending" &&
      projectDecisionRunId(projection, request) === run.id &&
      request.responseCapability.type !== "not_resumable" &&
      (!terminalRunStatuses.has(run.status) ||
        (run.status === "completed" && request.responseCapability.type === "message")),
    ).map((request) => request.id),
  };
}

export async function controlProjectWorker(
  chat: T3ChatCoordinator,
  input: unknown,
  assertCurrent = () => {},
  botThreadId?: string,
  pauseOriginId?: string,
  clientAccess?: { deviceId: string | null },
  authorizeChange?: (
    exactRun: boolean, failedSelection?: ChatThread["modelSelection"], restartTaskId?: string,
  ) => Promise<{ resumeAssignment?: boolean; pauseOriginId?: string }>,
) {
  if (!isRecord(input)) throw new Error("Choose a supported worker action.");
  const { action, threadId, runId: requestedRunId } = input;
  if (clientAccess && (action === "follow-up" || input.message !== undefined || input.photos !== undefined))
    throw new Error("Worker conversations are read-only. Send your follow-up to Main Tot or the project bot.");
  const recoverWorktree = action === "recover-worktree";
  if (recoverWorktree && !clientAccess)
    throw new Error("Choose a replacement workspace from the worker thread.");
  const sendQueuedNow = action === "send-queued-now";
  const exactControl = action === "cancel-queued" || action === "stop" || recoverWorktree || sendQueuedNow;
  if (exactControl ? botThreadId !== undefined :
    !["list", "read", "wait-for-reset", "pause", "settle", "set-model", "resume", "follow-up"].includes(String(action)))
    throw new Error("Choose a supported worker action.");
  const { store, rpc } = chat;
  const session = chat.requireSession();
  const { environmentId } = session;
  const current = () => {
    assertCurrent();
    if (
      chat.session()?.id !== session.id || chat.session()?.epoch !== session.epoch ||
      rpc.runtime().environmentId !== environmentId ||
      ((exactControl || (clientAccess && ["pause", "resume", "settle"].includes(String(action))) || input.environmentId != null) && input.environmentId !== environmentId)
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
  const exactRead = action === "read" && typeof requestedRunId === "string";
  const latest = activeRun ??
    runs.findLast((item) => item.status !== "queued" && !item.promotedToRunId && !(item.status === "cancelled" && item.queueHeld)) ??
    runs.at(-1);
  const run = exactRead ? runs.find((item) => item.id === requestedRunId) : latest;
  const runId = requestedRunId;
  const settled = Boolean(thread.settledAt || thread.settledOverride === "settled");
  const inspectSettled = action === "settle" || Boolean(botThreadId && (exactRead || (action === "resume" && run?.id === runId)));
  const target = { environmentId, threadId };
  const owner = run && workerOwner(chat, environmentId, thread, run.id, botThreadId, inspectSettled, runs);
  if (thread.id !== threadId || !owner || !run)
    throw new Error("Choose a live, queued or paused worker in this Tot project.");
  const stop = store.get(`stopped-run:${run.id}`);
  const paused =
    typeof stop === "object" && stop?.threadId === threadId && stop.stopMode === "pause";
  const active = run.status !== "queued" && !terminalRunStatuses.has(run.status);
  const interrupted = ["interrupted", "cancelled"].includes(run.status);
  const queuedInput = (item: ChatRun) => projection.messages.find((message) =>
    message.id === item.userMessageId && message.runId === item.id &&
    message.role === "user" && !message.delegatedCompletion);
  const providerThread = projection.providerThreads?.find((item) => item.id === activeRun?.providerThreadId);
  const turns = projection.providerSessions?.find((item) => item.id === providerThread?.providerSessionId)
    ?.capabilities.turns;
  const providerTurn = activeRun && projection.providerTurns?.find((item) =>
    item.runAttemptId === activeRun.activeAttemptId && item.nodeId === activeRun.rootNodeId &&
    item.status === "running");
  const activeMessage = projection.messages.find((item) => item.id === activeRun?.userMessageId);
  const commandOnly = (message: ChatMessage | undefined) => message !== undefined &&
    !message.attachments?.length && /^(?:\/(?:compact|logout)$|\/goal(?:\s|$))/iu.test(message.text.trim());
  const hasGate = stop || owner.stopped || continuationGate(store, owner.originId) ||
    (owner.taskId && continuationGate(store, owner.taskId)) ||
    projection.runtimeRequests.some((request) => request.status === "pending" &&
      request.kind !== "dynamic_tool_call" && request.kind !== "auth_refresh" &&
      (projection.nodes.find((node) => node.id === request.nodeId)?.runId ?? activeRun?.id) === activeRun?.id) ||
    projection.turnItems?.some((item) => item.runId === activeRun?.id &&
      (item.type === "run_interrupt_request" || (item.type === "compaction" && item.status === "running")));
  const heldQueue = runs.some((item) => item.status === "queued" && item.queueHeld);
  const sendNowReason = (item: ChatRun, message: ChatMessage | undefined): string | undefined => {
    if (!message || message.notification) return "This automatic message stays in order.";
    if (settled || heldQueue || hasGate) return "Waiting for a hold or decision.";
    if (activeRun?.status !== "running" || !providerTurn) return "This message will run in queue order.";
    if (!turns?.supportsActiveSteering || turns.activeSteeringInterruptsTools)
      return "This provider cannot steer without interrupting the run.";
    if (item.sourcePlanRef || item.workspacePreparation || commandOnly(message) || commandOnly(activeMessage) ||
        JSON.stringify(item.modelSelection) !== JSON.stringify(activeRun.modelSelection))
      return "This message needs its own turn.";
    return undefined;
  };
  const queue = runs
    .filter((item) => item.status === "queued" && !awaitingStartupSteer(item, activeRun))
    .sort((left, right) => (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal))
    .map((item) => {
      const message = projection.messages.find((candidate) => candidate.id === item.userMessageId);
      const reason = sendNowReason(item, queuedInput(item));
      return {
        runId: item.id,
        held: item.queueHeld === true,
        ordinal: item.ordinal,
        summary: message?.text?.trim().split("\n", 1)[0]?.slice(0, 160),
        ...(clientAccess && message?.text ? { text: message.text.slice(0, 20_000) } : {}),
        canCancel: Boolean(queuedInput(item)),
        sendNowReason: reason,
        sendNowTargetRunId: reason === undefined ? activeRun?.id : undefined,
        modelSelection: item.modelSelection,
      };
    });
  const failure = run.status === "failed" ? rootProviderFailure(projection, run) : null;
  const resetAt = failure?.class === "usage_limit" ? failure.resetAt : null;
  const recovery = thread.limitRecovery?.runId === run.id ? thread.limitRecovery : null;
  const missingWorktree =
    clientAccess && !activeRun && !queue.length && !stop && !owner.stopped &&
    !continuationGate(store, owner.originId) &&
    !(owner.taskId && continuationGate(store, owner.taskId)) &&
    !projection.runtimeRequests.some((request) => request.status === "pending")
      ? missingWorktreePath(thread, failure)
      : null;
  const steeringNotice = clientAccess ? projection.turnItems?.findLast((item) =>
    item.type === "system_notice" && item.runId === run.id && item.title === "Steering not confirmed") : undefined;
  const view = {
    ...target,
    runId: run.id,
    supportsExactControl: !settled && latest?.id === run.id,
    canSettle: latest?.id === run.id && nativeSettlementState(projection) === "ready",
    ...(settled ? { settled: true } : {}),
    status: paused && active ? "pausing" : paused && interrupted ? "paused" : run.status,
    modelSelection: thread.modelSelection,
    ...(steeringNotice?.type === "system_notice" ? { steeringNotice: steeringNotice.message } : {}),
    ...(failure?.class === "usage_limit" ? { usageLimit: { resetAt, autoResume: recovery?.autoResume === true } } : {}),
    ...(queue.length ? { queue } : {}),
    ...(missingWorktree ? { missingWorktree } : {}),
  };
  if (action === "read") return view;
  if (typeof runId !== "string" || !runId) throw new Error("Choose the exact worker run.");
  if (settled && action !== "settle")
    throw new Error(interrupted && !paused
      ? "This worker was cancelled and settled. It cannot be resumed. Verify what remains before starting separate work."
      : "This worker is settled and cannot be changed here.");
  let { message: requestedMessage, clientRequestId } = input;
  if (authorizeChange && !settled) {
    const recoveryRequestId = `restart-recovery:${runId}`;
    const recoveryKey = workerFollowupKey(environmentId, threadId, runId, recoveryRequestId);
    const recoveryReceipt = action === "follow-up" && input.modelSelection === undefined &&
      (input.mode === undefined || input.mode === "auto")
      ? store.get(`worker-follow-up:${recoveryKey}`)
      : null;
    const verifiedReplay = recoveryReceipt?.input === JSON.stringify([resumeWorkerAssignment, undefined, "auto"]) &&
      recoveryReceipt.accepted.threadId === threadId &&
      recoveryReceipt.accepted.messageId === `tot-worker-follow-up:${recoveryKey}`;
    // A historical run can return its exact recovery receipt, never start a new turn.
    const recoveryRun = run.id === runId ? run : verifiedReplay ? runs.find((item) => item.id === runId) : undefined;
    const recoveryAllowed = () => {
      if (!recoveryRun?.restartContinuationOfRunId ||
          store.get(`stopped-run:${recoveryRun.restartContinuationOfRunId}`)) return false;
      if (recoveryRun.id === run.id) return true;
      const previousOwner = workerOwner(chat, environmentId, thread, recoveryRun.id, botThreadId, false, runs);
      return !!previousOwner && !previousOwner.stopped && previousOwner.originId === owner.originId &&
        !store.get(`stopped-run:${recoveryRun.id}`) && !continuationGate(store, previousOwner.originId) &&
        !(previousOwner.taskId && continuationGate(store, previousOwner.taskId));
    };
    const authorization = await authorizeChange(
      run.id === runId && (paused || run.status === "completed" || active),
      run.id === runId && run.status === "failed" ? thread.modelSelection : undefined,
      recoveryRun?.status === "completed" && !hasGate && !queue.length && recoveryAllowed()
        ? recoveryRun.delegatedTaskId ?? undefined : undefined,
    );
    pauseOriginId = authorization.pauseOriginId;
    if (authorization.resumeAssignment) {
      requestedMessage = resumeWorkerAssignment;
      clientRequestId = recoveryRequestId;
    }
    current();
    const currentOwner = workerOwner(chat, environmentId, thread, run.id, botThreadId, false, runs);
    if (!currentOwner || currentOwner.stopped || currentOwner.dispatch !== owner.dispatch ||
        currentOwner.originId !== owner.originId ||
        JSON.stringify(store.get(`stopped-run:${run.id}`)) !== JSON.stringify(stop))
      throw new Error("The worker's stop or ownership changed. Read its current state.");
    if (authorization.resumeAssignment && verifiedReplay) {
      if (!recoveryAllowed() || continuationGate(store, currentOwner.originId) ||
          (currentOwner.taskId && continuationGate(store, currentOwner.taskId)))
        throw new Error("The worker's stop or ownership changed. Read its current state.");
      return recoveryReceipt.accepted;
    }
  }

  if (action === "settle") {
    if (run.id !== runId || (!settled && !view.canSettle))
      throw new Error("This worker changed or still has active work, queued messages, a decision, or a keep-active setting.");
    current();
    if (!settled) await chat.command({
      type: "thread.auto-settle",
      commandId: `tot-worker-settle:${threadId}:${runId}:${thread.updatedAt}`,
      threadId,
      snapshotAt: thread.updatedAt,
      settledAt: new Date().toISOString(),
    });
    current();
    store.transaction(() => {
      const disposition = store.get(`stopped-run:${runId}`);
      if (typeof disposition === "object" && disposition?.threadId === threadId && disposition.stopMode === "pause")
        store.set(`stopped-run:${runId}`, { ...disposition, stopMode: "stop", retiredEnvironmentId: environmentId });
      const saved = store.get("paused-agents", []);
      const remaining = saved.filter((item) => item.threadId !== threadId || item.environmentId !== environmentId);
      if (remaining.length !== saved.length) store.set("paused-agents", remaining);
    });
    chat.notify(["agents", "work", "threads"]);
    return { ...target, runId, status: "confirmed" as const };
  }

  if (recoverWorktree) {
    if (run.id !== runId || missingWorktree === null || input.worktreePath !== missingWorktree)
      throw new Error("This worker no longer has the selected missing worktree.");
    current();
    await chat.command({
      type: "thread.metadata.update",
      commandId: `tot-worker-workspace-recovery:${randomUUID()}`,
      threadId,
      recoverMissingWorktreeRunId: runId,
      expectedWorktreePath: missingWorktree,
      expectedBranch: thread.branch,
      worktreePath: null,
      branch: null,
    });
    chat.notify(["agents", "work"]);
    return { ...target, runId, status: "confirmed" as const };
  }

  if (sendQueuedNow) {
    const selected = queue.find((item) => item.runId === runId);
    if (!selected) throw new Error("That message is no longer queued. Refresh the worker.");
    if (selected.sendNowReason) throw new Error(selected.sendNowReason);
    if (!clientAccess || typeof input.targetRunId !== "string" || selected.sendNowTargetRunId !== input.targetRunId)
      throw new Error("The active run changed. Refresh the worker.");
    const source = runs.find((item) => item.id === runId);
    const message = source && queuedInput(source);
    if (!message) throw new Error("The queued message changed.");
    const commandId = "tot-worker-send-queued:" +
      createHash("sha256").update(JSON.stringify([environmentId, threadId, runId, input.targetRunId])).digest("hex");
    current();
    await chat.command({
      type: "queued-message.promote-to-steer", commandId, threadId,
      queuedRunId: runId, targetRunId: input.targetRunId, expectedMessageId: message.id,
    });
    current();
    chat.notify(["agents", "work", "threads"]);
    return { ...target, runId, status: "confirmed" as const };
  }

  if (action === "cancel-queued") {
    const selected = runs.find((item) => item.id === runId && item.status === "queued");
    if (!selected) throw new Error("That run is no longer queued. Refresh the worker.");
    const message = queuedInput(selected);
    if (!message)
      throw new Error("This run is not an independently cancellable queued message.");
    const commandId = "tot-worker-cancel-queued:" +
      createHash("sha256").update(JSON.stringify([environmentId, threadId, runId])).digest("hex");
    current();
    try {
      await chat.command({
        type: "queued-run.cancel", commandId, threadId, runId, expectedMessageId: message.id,
      });
    } catch (error) {
      current();
      if (error instanceof Error && "rejectedBeforeCommit" in error && error.rejectedBeforeCommit === true)
        throw error;
      const latest = await rpc.request("orchestration.getThreadProjection", {
        threadId, includeRunId: runId,
      }).catch(() => null);
      current();
      if (latest?.thread.id !== threadId || !latest.runs.some((item) =>
        item.id === runId && item.userMessageId === message.id &&
        item.status === "cancelled" && item.startedAt === null))
        throw new Error("Cancellation could not be confirmed. Reopen the worker and check whether the message is still queued.", { cause: error });
    }
    current();
    chat.notify(["agents", "work"]);
    return { ...target, runId, status: "confirmed" as const };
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

  const commandKey = workerFollowupKey(
    environmentId, threadId, runId,
    clientRequestId ?? (action === "set-model" ? input.modelSelection : null),
  );
  const followupKey = `worker-follow-up:${commandKey}` as const;
  const deliveryMode = input.mode ?? "auto";
  if (
    action === "follow-up" &&
    deliveryMode !== "auto" &&
    deliveryMode !== "steer" &&
    deliveryMode !== "restart"
  )
    throw new Error("Choose auto, steer or restart for this follow-up.");
  const request = JSON.stringify([requestedMessage, input.modelSelection, deliveryMode]);
  const followupCommand = `tot-worker-follow-up:${commandKey}`;
  const followup = action === "follow-up" || action === "set-model" ? store.get(followupKey) : null;
  if (followup) {
    if (followup.input !== request && (deliveryMode !== "auto" || followup.input !== JSON.stringify([requestedMessage, input.modelSelection])))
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
      ((action === "follow-up" || action === "set-model") && !active && !paused && queue.length && !queue.some((item) => item.held)))
  )
    throw new Error("The worker already has queued work. Read its state again after that work starts.");
  const questionRun = action === "follow-up" && isProjectWorkerThread(thread)
    ? latestExecutedRun(runs)
    : undefined;
  if (action !== "pause" && projection.runtimeRequests.some((request) => request.status === "pending" &&
    !(questionRun && isSupersededWorkerQuestion(
      request, runs, questionRun, projectDecisionRunId(projection, request),
    ))))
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
  const limitedSwitch = failure?.class === "usage_limit" && Boolean(requestedModel) &&
    (action === "set-model" || action === "follow-up");
  const modelOnlyHandoff = action === "set-model" && changesActiveModel && !effortHandoff;
  if (action === "set-model" && !effortHandoff && !modelOnlyHandoff && !limitedSwitch) {
    if (!requestedModel) throw new Error("Choose an available worker model.");
    current();
    await chat.command({
      type: "thread.model-selection.set",
      commandId: `tot-worker-model:${commandKey}:${randomUUID()}`,
      threadId,
      modelSelection: requestedModel,
    });
    return { ...view, modelSelection: requestedModel, ...(run.status === "failed" ? { nextAction: "follow-up" } : {}) };
  }
  if (action === "pause") {
    if (!active && !(paused && interrupted)) throw new Error("This run already finished.");
    if (stop && !paused) throw new Error("This worker already has a stop request.");
    const newPause = active ? {
      threadId,
      stopMode: "pause" as const,
      pauseOriginId: queue.length ? undefined : paused ? stop.pauseOriginId : pauseOriginId,
      requestedAt: paused ? stop.requestedAt : new Date().toISOString(),
      pausedQueueRunIds: paused
        ? stop.pausedQueueRunIds
        : queue.filter((item) => !item.held).map((item) => item.runId),
    } : null;
    const clearUnconfirmedPause = () => {
      if (newPause && JSON.stringify(store.get(`stopped-run:${runId}`)) === JSON.stringify(newPause))
        store.delete(`stopped-run:${runId}`);
    };
    if (newPause) {
      current();
      store.set(`stopped-run:${runId}`, newPause);
      try {
        await chat.command({
          type: "run.interrupt",
          commandId: `tot-worker-pause:${commandKey}`,
          threadId,
          runId,
          holdQueue: true,
          reason: "User paused this worker in Tot.",
        });
      } catch (error) {
        if (!paused && isRecord(error) && error.rejectedBeforeCommit === true)
          clearUnconfirmedPause();
        throw error;
      }
    }
    const snapshot = active
      ? await rpc.request("orchestration.getThreadProjection", { threadId })
      : projection;
    const result = snapshot.runs.find((item) => item.id === runId);
    const confirmed = result && ["interrupted", "cancelled"].includes(result.status);
    current();
    if (result && !confirmed && terminalRunStatuses.has(result.status)) clearUnconfirmedPause();
    if (result && confirmed && store.get(`stopped-run:${runId}`))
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
      status: confirmed ? "paused" : result && terminalRunStatuses.has(result.status) ? result.status : "pausing",
    };
  }

  const limitedResume = action === "resume" && failure?.class === "usage_limit";
  if (limitedResume && (stop || queue.length)) throw new Error("This worker has stopped or queued work.");
  if (action === "resume" && run.status === "completed")
    throw new Error("This run completed. Use follow-up for authorized remaining work on the still-open worker.");
  if (action === "resume" && !limitedResume && (!paused || !interrupted))
    throw new Error("Wait for the exact paused run before resuming.");
  if ((action === "follow-up" || modelOnlyHandoff || limitedSwitch) && !replay && !effortHandoff &&
      (stop || interrupted || queue.some((item) => item.held)))
    throw new Error(
      "This worker is paused, stopped or has held messages. Resolve that before sending a follow-up.",
    );
  const message = modelOnlyHandoff || (limitedSwitch && action === "set-model") || (limitedResume && !requestedMessage)
    ? "Continue the current assignment in this checkout. Carry over the progress and constraints and finish the remaining work."
    : typeof requestedMessage === "string" ? requestedMessage.trim() : "";
  if (
    action === "follow-up" &&
    (!message || typeof clientRequestId !== "string" || !clientRequestId.trim())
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
    if (latest.thread.id !== threadId || latest.runs.findLast((item) => item.status !== "queued" && !item.promotedToRunId)?.id !== runId ||
        workerOwner(chat, environmentId, latest.thread, runId, botThreadId, false, latest.runs)?.stopped !== false ||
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
  // A desktop Resume is a user continuation. Sending the parent as the sender turns it
  // into an ordinary agent follow-up, which correctly rejects interrupted runs.
  const manualResume = action === "resume" && !!clientAccess && !botThreadId;
  if (manualResume) {
    const shell = await rpc.shellSnapshot();
    const root = shell.projects.find(project => project.id === thread.projectId)?.workspaceRoot;
    if (!root) throw new Error("The project folder is unavailable.");
    const checkout = await realpath(thread.worktreePath ?? root);
    const busy = shell.threads.filter(other =>
      other.projectId === thread.projectId && other.id !== threadId &&
      !other.id.startsWith("tot-project-bot:") && !other.deletedAt && !other.archivedAt &&
      (other.activeRunId || other.pendingRuntimeRequest || other.heldQueueCount ||
       other.pendingBackgroundTasks?.length ||
       ["preparing", "starting", "running", "waiting", "queued"].includes(other.activityRunStatus ?? other.status)));
    const paths = await Promise.all(busy.map(other => realpath(other.worktreePath ?? root)));
    current();
    if (paths.includes(checkout)) return { ...target, runId, status: "waiting-for-checkout" as const };
  }
  // Do not replay a rejected agent-follow-up receipt when the user retries.
  const commandId = manualResume ? `tot-user-resume:${commandKey}` :
    action === "resume" ? `tot-worker-resume:${commandKey}` : followupCommand;
  if (action === "follow-up" && deliveryMode === "steer" && requestedModel && changesActiveModel)
    throw new Error("Steering keeps the active model. Use a handoff to apply the new selection now.");
  const handoff = modelOnlyHandoff ||
    (action === "follow-up" && !effortHandoff &&
      ((!limitedSwitch && deliveryMode === "restart") || changesActiveModel));
  if (handoff && (!requestedModel || (!active && !replay)))
    throw new Error("Choose a new model or effort for the exact active worker run.");
  const resumeWorker = action === "resume" || effortHandoff || limitedSwitch;
  let mode: "auto" | "steer" | "steer_or_start" | "restart" = "auto";
  if (handoff) mode = "restart";
  else if (!resumeWorker && deliveryMode === "steer") mode = "steer_or_start";
  current();
  const accepted = await rpc.request(
    "orchestration.sendToThread",
    {
      projectId: thread.projectId,
      threadId,
      commandId,
      messageId: commandId,
      text:
        resumeWorker && !limitedSwitch && !limitedResume
          ? [
              "Resume the remaining work from the paused run in this checkout. Keep existing changes and the original scope.",
              message,
            ]
              .filter(Boolean)
              .join("\n\n")
          : message,
      mode,
      ...(handoff ? { targetRunId: runId } : {}),
      ...(requestedModel ? { modelSelection: requestedModel } : {}),
      ...(!manualResume && thread.lineage.parentThreadId ? { senderThreadId: thread.lineage.parentThreadId } : {}),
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
  if (accepted.threadId !== threadId || accepted.messageId !== commandId)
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

export type DismissWorkerResult = {
  ok: true;
  threadId: string;
  projectId: string | null;
  title: string;
  worktreeCleaned: boolean;
};

/**
 * Delete an idle worker the user no longer needs and record the confirmed dismissal.
 */
export async function dismissProjectWorker(
  chat: T3ChatCoordinator,
  input: unknown,
): Promise<DismissWorkerResult> {
  if (!isRecord(input) || typeof input.threadId !== "string" || !input.threadId.trim())
    throw new Error("Choose a worker thread to delete.");
  const threadId = input.threadId.trim();
  const { store, rpc } = chat;
  const session = chat.requireSession();
  const { environmentId } = session;
  if (input.environmentId != null && input.environmentId !== environmentId)
    throw new Error("Choose a worker on the current Tot host.");
  if (
    threadId === session.threadId ||
    threadId.startsWith("tot-project-bot:") ||
    threadId.startsWith("tot-persona:")
  )
    throw new Error("Only project worker threads can be deleted here.");

  const current = () => {
    if (chat.session()?.id !== session.id || chat.session()?.epoch !== session.epoch ||
        rpc.runtime().environmentId !== environmentId)
      throw new Error("The Tot host changed. Reopen the worker before deleting.");
  };
  const read = async () => {
    const projection = await rpc.request("orchestration.getThreadProjection", { threadId });
    current();
    if (projection.thread.id !== threadId || !projection.thread.lineage.parentThreadId)
      throw new Error("Only project worker threads can be deleted here.");
    return projection;
  };
  const projection = await read();
  const { thread } = projection;
  const parentThreadId = thread.lineage.parentThreadId!;
  const title = thread.title || "Project work";
  const projectId = thread.projectId ?? null;
  const worktreePath = thread.worktreePath ?? null;
  const attemptKey = `worker-dismiss-attempt:${environmentId}:${threadId}` as const;
  const namedBlock = (snapshot: ChatProjection) =>
    idleThreadDeletionBlock(snapshot)?.replace(/^This worker/, `“${title}”`);

  if (thread.deletedAt && store.get(`dismissed-worker:${environmentId}:${threadId}`))
    return { ok: true, threadId, projectId, title, worktreeCleaned: false };
  if (!thread.deletedAt) {
    const block = namedBlock(projection);
    if (block) throw new Error(block);
    const attempt = store.get(attemptKey) ?? {
      commandId: `tot-worker-dismiss-delete:${randomUUID()}`,
      expectedIdleRunIds: projection.runs.map((run) => run.id),
    };
    store.set(attemptKey, attempt);
    const cleanupKey = workerDeleteCleanupKey(environmentId, threadId);
    if (projectId && worktreePath && thread.branch)
      store.set(cleanupKey, { projectId, threadId, path: worktreePath, branch: thread.branch });
    try {
      await rpc.request("orchestration.dispatchCommand", {
        type: "thread.delete", threadId, ...attempt,
      }, { mutation: true });
    } catch (error) {
      current();
      const rejected = error instanceof Error && "rejectedBeforeCommit" in error &&
        error.rejectedBeforeCommit === true;
      if (rejected && store.get(attemptKey)?.commandId === attempt.commandId) {
        store.delete(attemptKey);
        store.delete(cleanupKey);
      }
      const observed = await read().catch(() => null);
      current();
      if (!observed?.thread.deletedAt) {
        const block = observed && namedBlock(observed);
        throw new Error(block ?? (rejected
          ? "The worker changed before deletion. Review it and confirm Delete again."
          : "Worker deletion is unconfirmed. Reopen the worker before trying again."), { cause: error });
      }
    }
    current();
  }

  const dismissedAt = new Date().toISOString();
  store.transaction(() => {
    store.delete(attemptKey);
    store.set(`closed-worker:${environmentId}:${threadId}`, {
      dismissedByUser: true,
      dismissedAt,
    });
    store.set(`dismissed-worker:${environmentId}:${threadId}`, {
      threadId,
      projectId,
      parentThreadId,
      title,
      dismissedAt,
      worktreePath,
      branch: thread.branch ?? null,
      note: "User deleted this worker thread because it is no longer needed. Forget it, do not resume it, and do not follow up on it.",
    });

    // Dismiss any pending/prepared worker reports and remove their wakes.
    const reports = store.db
      .prepare(
        "SELECT key, value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value, '$.event.threadId') = ?",
      )
      .all(threadId) as { key: string; value: string }[];
    for (const row of reports) {
      try {
        const parsed = JSON.parse(row.value);
        if (parsed && parsed.phase !== "dismissed" && parsed.phase !== "delivered") {
          store.set(row.key as `worker-report:${string}`, { ...parsed, phase: "dismissed" });
        }
        const wakeKey = `worker-wake:report-${row.key.slice("worker-report:".length)}`;
        store.db.prepare("DELETE FROM worker_wakes WHERE key = ?").run(wakeKey);
      } catch {}
    }

    // Remove from paused-agents roster.
    const paused = store.get("paused-agents", []);
    const remainingPaused = paused.filter(
      (item) => item.threadId !== threadId || item.environmentId !== environmentId,
    );
    if (remainingPaused.length !== paused.length) store.set("paused-agents", remainingPaused);

    // Clear any pending input records targeting this deleted worker.
    const pendingInputs = store.get("pending-input-records", []);
    let inputsChanged = false;
    const updatedInputs = pendingInputs.map((record) => {
      if (
        record.threadId === threadId &&
        record.environmentId === environmentId &&
        ["pending", "unverified"].includes(record.status)
      ) {
        inputsChanged = true;
        return { ...record, status: "dismissed" as const };
      }
      return record;
    });
    if (inputsChanged) store.set("pending-input-records", updatedInputs);
  });


  chat.notify(["agents", "work"]);
  return { ok: true, threadId, projectId, title, worktreeCleaned: false };
}
