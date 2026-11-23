import { createHash, randomUUID } from "node:crypto";
import { actingFor, bindActingFor } from "../acting-for.ts";
import { mergeRetained } from "../accepted-runs.ts";
import { normalizeModelSelection } from "../model-options.ts";
import { ownerRequestId } from "../request-owner.ts";
import { isRecord } from "../shared/json.ts";
import { terminalRunStatuses } from "../shared/live-thread.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import { rememberStoppedAgent, recordAgentResume } from "../job-control.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { nativeModelSelection, type ChatThread } from "./contracts.ts";

export const projectWorkerControlTool: McpTool = {
  name: "tot_worker_control",
  description:
    "List active workers on Tot's host, optionally by projectId. Read the exact thread and run before changing it. Send follow-up with message and a stable clientRequestId. Use auto for related work, steer to redirect the active turn, and queue for a separate turn. When the user asks to switch an active worker's provider, model or reasoning now, use follow-up with mode restart and modelSelection {instanceId, model, options?}. The host hands the existing thread and checkout to the new selection. Use resume with an optional message and model for a paused worker. Check the receipt and pass the user's exact words as evidence.",
  inputSchema: {
    type: "object",
    properties: {
      action: { enum: ["list", "read", "pause", "set-model", "resume", "follow-up"] },
      environmentId: { type: "string" },
      projectId: { type: "string" },
      threadId: { type: "string" },
      runId: { type: "string" },
      modelSelection: {
        type: "object",
        description: "Exact provider instance and model. Include the model's advertised reasoning effort in options when the user requests it.",
      },
      message: { type: "string" },
      mode: { enum: ["auto", "steer", "queue", "restart"] },
      clientRequestId: { type: "string" },
      evidence: { type: "string" },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export function workerControlEvidence(text: string | undefined, evidence: unknown) {
  if (typeof evidence !== "string" || !evidence.trim() || !text?.includes(evidence))
    throw new Error("Changing a worker needs the current user's exact instruction.");
}

function workerOwner(
  chat: T3ChatCoordinator,
  environmentId: string,
  thread: Pick<
    ChatThread,
    "id" | "projectId" | "lineage" | "archivedAt" | "deletedAt" | "settledAt" | "settledOverride"
  >,
  runId: string,
  botThreadId?: string,
) {
  const { store } = chat;
  const target = { environmentId, threadId: thread.id };
  const owner = actingFor(store, { ...target, runId }) ?? actingFor(store, target);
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
) {
  if (!isRecord(input)) throw new Error("Choose a supported worker action.");
  const { action, threadId, runId } = input;
  if (!["list", "read", "pause", "set-model", "resume", "follow-up"].includes(String(action)))
    throw new Error("Choose a supported worker action.");
  const { store, rpc } = chat;
  const session = chat.requireSession();
  const { environmentId } = session;
  const current = () => {
    assertCurrent();
    if (
      chat.session()?.epoch !== session.epoch ||
      rpc.runtime().environmentId !== environmentId ||
      (input.environmentId != null && input.environmentId !== environmentId)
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
      if (!id || !workerOwner(chat, environmentId, thread, id, botThreadId)) return [];
      const stop = store.get(`stopped-run:${id}`);
      const paused =
        typeof stop === "object" && stop?.threadId === thread.id && stop.stopMode === "pause";
      const status = thread.activityRunStatus ?? thread.status;
      if (
        !thread.activeRunId &&
        thread.status !== "queued" &&
        !(paused && ["interrupted", "cancelled"].includes(status))
      )
        return [];
      return [
        {
          threadId: thread.id,
          runId: id,
          title: thread.title,
          projectId: thread.projectId,
          status: paused ? (thread.activeRunId ? "pausing" : "paused") : status,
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
  const run = runs.findLast((item) => item.status !== "queued");
  const target = { environmentId, threadId };
  const owner = run && workerOwner(chat, environmentId, thread, run.id, botThreadId);
  if (thread.id !== threadId || !owner || !run)
    throw new Error("Choose a live or paused worker in this Tot project.");
  const stop = store.get(`stopped-run:${run.id}`);
  const paused =
    typeof stop === "object" && stop?.threadId === threadId && stop.stopMode === "pause";
  const active = !terminalRunStatuses.has(run.status);
  const interrupted = ["interrupted", "cancelled"].includes(run.status);
  const queue = runs
    .filter((item) => item.status === "queued")
    .map((item) => ({
      runId: item.id,
      held: item.queueHeld === true,
      modelSelection: item.modelSelection,
    }));
  const view = {
    ...target,
    runId: run.id,
    status: paused && active ? "pausing" : paused && interrupted ? "paused" : run.status,
    modelSelection: thread.modelSelection,
    ...(queue.length ? { queue } : {}),
  };
  if (action === "read") return view;
  if (typeof runId !== "string" || !runId) throw new Error("Choose the exact worker run.");

  const commandKey = createHash("sha256")
    .update(JSON.stringify([environmentId, threadId, runId, input.clientRequestId ?? null]))
    .digest("hex");
  const followupKey = `worker-follow-up:${commandKey}` as const;
  const deliveryMode = input.mode ?? "auto";
  if (
    action === "follow-up" &&
    deliveryMode !== "auto" &&
    deliveryMode !== "steer" &&
    deliveryMode !== "queue" &&
    deliveryMode !== "restart"
  )
    throw new Error("Choose auto, steer, queue, or restart for this follow-up.");
  const request = JSON.stringify([input.message, input.modelSelection, deliveryMode]);
  const followup = action === "follow-up" ? store.get(followupKey) : null;
  if (followup) {
    if (followup.input !== request && (deliveryMode !== "auto" || followup.input !== JSON.stringify([input.message, input.modelSelection])))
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
  const followupCommand = `tot-worker-follow-up:${commandKey}`;
  const replay =
    action === "follow-up" && projection.messages.some((message) => message.id === followupCommand);
  if (run.id !== runId && !replay)
    throw new Error("The worker moved to another run. Read its current state.");
  if (owner.stopped) throw new Error("The user stopped this worker's original request.");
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

  if (action === "set-model") {
    if (!requestedModel) throw new Error("Choose an available worker model.");
    if (active && requestedModel.instanceId !== savedModel.instanceId)
      throw new Error("Use a handoff to switch the provider of an active worker.");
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
  if (action === "follow-up" && !replay && (stop || interrupted || queue.some((item) => item.held)))
    throw new Error(
      "This worker is paused, stopped or has held messages. Resolve that before sending a follow-up.",
    );
  const message = typeof input.message === "string" ? input.message.trim() : "";
  if (
    action === "follow-up" &&
    (!message || typeof input.clientRequestId !== "string" || !input.clientRequestId.trim())
  )
    throw new Error("A follow-up needs its message and a stable clientRequestId.");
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
  current();
  const commandId = action === "resume" ? `tot-worker-resume:${commandKey}` : followupCommand;
  const selected = requestedModel ?? savedModel;
  const activeSelection = nativeModelSelection(run.modelSelection);
  const changesActiveModel =
    active &&
    (selected.instanceId !== activeSelection.instanceId ||
      selected.model !== activeSelection.model ||
      (requestedModel !== undefined &&
        JSON.stringify(selected.options) !== JSON.stringify(activeSelection.options)));
  if (action === "follow-up" && deliveryMode === "steer" && requestedModel && changesActiveModel)
    throw new Error("Steering keeps the active model. Use a handoff to apply the new selection now.");
  const handoff = action === "follow-up" && deliveryMode === "restart";
  if (handoff && (!requestedModel || (!active && !replay)))
    throw new Error("Choose a new model or effort for the exact active worker run.");
  const mode = action === "follow-up"
    ? deliveryMode === "restart" || deliveryMode === "steer"
      ? deliveryMode
      : deliveryMode === "queue" || changesActiveModel
        ? "queue"
        : "auto"
    : "auto";
  const accepted = await rpc.request(
    "orchestration.sendToThread",
    {
      projectId: thread.projectId,
      threadId,
      commandId,
      messageId: commandId,
      text:
        action === "resume"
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
      ...(thread.lineage.parentThreadId ? { senderThreadId: thread.lineage.parentThreadId } : {}),
      ...(action === "resume"
        ? {
            resumeRunId: runId,
            resumeQueuedRunIds: paused ? (stop.pausedQueueRunIds ?? []) : [],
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
    if (action === "resume" || (owner.route === "worker" && accepted.runId !== runId))
      recordAgentResume(
        store,
        { ...target, pausedEnvironmentId: environmentId },
        runId,
        accepted,
        stop,
        selected,
      );
  });
  chat.notify(["agents", "work"]);
  return accepted;
}
