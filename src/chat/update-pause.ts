import { ownerRequestId } from "../request-owner.ts";
import { HostUpdateBusyError, waitingForProviderSession } from "../shared/host-update.ts";
import type { ChatProjection, ChatRuntimeRequest } from "./contracts.ts";
import type { ChatMethods } from "../shared/chat-contracts.ts";
import type { ChatProviderSession, InputReceipt } from "../shared/settings.ts";
import type { Store } from "../store.ts";

export type UpdatePause = {
  phase: "prepared" | "paused";
  fromCommit: string;
  environmentId: string;
  sessionId: string;
  threadId: string;
  epoch: string;
  cursor: number;
  retainedMessageQuestions: string[];
  observedAt: string;
  runs: { threadId: string; runId: string }[];
};

export function blockingUpdateDecision(request: ChatRuntimeRequest) {
  return request.status === "pending" &&
    request.kind !== "dynamic_tool_call" &&
    !(request.kind === "user_input" && request.responseCapability.type === "message");
}

export function updateDecisionError(
  projection: ChatProjection,
  environmentId: string,
  request: ChatRuntimeRequest,
) {
  return new HostUpdateBusyError(
    "Waiting for a pending provider decision in an active thread before updating.",
    { environmentId, projectId: projection.thread.projectId, threadId: projection.thread.id, requestId: request.id },
  );
}

/** A stopped intake can preserve a send only if its original payload and target are still bound. */
export function canRetainUpdateInput(
  store: Store,
  session: ChatProviderSession,
  input: InputReceipt,
) {
  if (
    !input.id ||
    !input.workId ||
    !input.commandId ||
    !input.messageId ||
    (input.epoch && input.epoch !== session.epoch) ||
    !["user", "tool-result"].includes(input.kind)
  )
    return false;
  const command = input.command;
  if (
    command &&
    (command.type !== "message.dispatch" ||
      command.commandId !== input.commandId ||
      command.threadId !== session.threadId ||
      command.messageId !== input.messageId)
  )
    return false;
  if (input.kind === "tool-result" && command?.type === "message.dispatch") return true;

  // Older foreground receipts kept their payload in the saved work and message rows.
  const source = store.get(`work-source:${input.workId}`);
  return (
    source?.backend === "tot-t3" &&
    source.sessionId === session.id &&
    source.environmentId === session.environmentId &&
    source.epoch === session.epoch &&
    source.threadId === session.threadId &&
    store.get(`chat-message-work:${session.id}:${input.messageId}`) === input.workId &&
    store.get(`chat-message-input:${session.id}:${input.messageId}`) === input.id &&
    store.all("work", "id=?", input.workId).length === 1
  );
}

export const updateSendUnconfirmed =
  "Message saved. Backend delivery is unconfirmed. Tot did not resend it.";

export class ProviderSessionUpdatePending extends HostUpdateBusyError {
  readonly threadId: string;
  readonly runId: string;

  constructor(threadId: string, runId: string) {
    super(waitingForProviderSession);
    this.threadId = threadId;
    this.runId = runId;
  }
}

/** A shutdown may continue only work the native runtime can durably recover. */
export function updatePauseRuns(
  store: Store,
  projections: ChatProjection[],
  config: ChatMethods["server.getConfig"]["output"],
) {
  const active = projections.map(projection => ({
    projection,
    live: projection.runs.filter(run =>
      ["running", "waiting", "preparing", "starting", "queued"].includes(run.status),
    ),
  })).filter(({ live }) => live.length > 0);
  for (const { projection } of active) {
    const decision = projection.runtimeRequests.find(blockingUpdateDecision);
    if (decision) throw updateDecisionError(projection, config.environment.environmentId, decision);
  }
  const runs: UpdatePause["runs"] = [];
  for (const { projection, live } of active) {
    const { thread } = projection;
    if (!config.environment.capabilities.threadRestartContinuation)
      throw new HostUpdateBusyError(
        "This backend needs an idle update before it supports safe continuation.",
      );
    const override = config.settings.projectSettingsOverrides?.[thread.projectId];
    if (
      (override?.continueThreadsAfterServerUpdate ??
        config.settings.continueThreadsAfterServerUpdate) !== true
    )
      throw new HostUpdateBusyError(
        "Automatic continuation is disabled for active work. Waiting for it to finish.",
      );
    if (
      thread.archivedAt ||
      thread.deletedAt ||
      thread.settledOverride === "settled" ||
      (thread.snoozedUntil && Date.parse(thread.snoozedUntil) > Date.now())
    )
      throw new HostUpdateBusyError(
        "Waiting for an active thread to reach its hold before updating.",
      );
    const byId = new Map<string, ChatProjection["runs"][number]>(projection.runs.map(run => [run.id, run]));
    const sources = new Set<string>(live.map(run => run.id));
    for (const id of sources) {
      const run = byId.get(id);
      if (run?.restartContinuationOfRunId) sources.add(run.restartContinuationOfRunId);
      if (run?.usageLimitContinuationOfRunId) sources.add(run.usageLimitContinuationOfRunId);
    }
    for (const id of sources) {
      if (store.get(`stopped-run:${id}`))
        throw new HostUpdateBusyError("Waiting for an explicit stop to finish before updating.");
    }
    const terminal = new Set<string>(projection.runs.filter(run => !sources.has(run.id) &&
      ["completed", "failed", "interrupted", "cancelled"].includes(run.status),
    ).map(run => run.id));
    const mayBeLive = (runId?: string | null) => !runId || !terminal.has(runId);
    for (const work of store.all("work")) {
      const source = store.get(`work-source:${work.id}`);
      const belongs =
        (source?.environmentId === config.environment.environmentId &&
          source.threadId === thread.id && mayBeLive(source.runId ?? work.run_id)) ||
        store
          .get(`workers:${work.id}`, [])
          .some(
            (worker) =>
              worker.environmentId === config.environment.environmentId &&
              worker.threadId === thread.id && mayBeLive(worker.runId),
          );
      if (!belongs) continue;
      const goal = ownerRequestId(store, work.id);
      if (
        store.get(`stop:${work.id}`) ||
        store
          .get("ordered-work")
          ?.items.some(
            (item) =>
              item.workId &&
              (ownerRequestId(store, item.workId)) === goal &&
              item.gate !== "continue",
          )
      )
        throw new HostUpdateBusyError("Waiting for held work to reach its pause before updating.");
    }
    for (const run of live) {
      // Queued runs keep their native queue identity and held state across shutdown.
      if (run.status === "queued") continue;
      const provider = projection.providerThreads.find(
        (provider) => provider.id === run.providerThreadId,
      );
      const session =
        provider &&
        projection.providerSessions.find((session) => session.id === provider.providerSessionId);
      if (
        run.status === "starting" ||
        run.status === "preparing" ||
        !provider ||
        provider.ownerNodeId !== null ||
        !provider.nativeThreadRef?.nativeId ||
        provider.nativeThreadRef.strength !== "strong" ||
        provider.nativeThreadRef.driver !== provider.driver ||
        !session ||
        provider.providerInstanceId !== session.providerInstanceId ||
        provider.driver !== session.driver ||
        ["stopped", "error"].includes(session.status) ||
        provider.providerInstanceId !== run.providerInstanceId ||
        (run.status === "running" && provider.status !== "active") ||
        (run.status === "running" &&
          !projection.providerTurns.some(
            (turn) =>
              turn.runAttemptId === run.activeAttemptId &&
              turn.providerThreadId === provider.id &&
              turn.status === "running",
          ))
      )
        throw new ProviderSessionUpdatePending(thread.id, run.id);
      runs.push({ threadId: thread.id, runId: run.id });
    }
  }
  return runs;
}
