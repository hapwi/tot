import { ownerRequestId } from "../request-owner.ts";
import { HostUpdateBusyError } from "../shared/host-update.ts";
import type { ChatProjection, ChatRuntimeRequest } from "./contracts.ts";
import type { ChatMethods } from "../shared/chat-contracts.ts";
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

/** A shutdown may continue only work the native runtime can durably recover. */
export function updatePauseRuns(
  store: Store,
  projections: ChatProjection[],
  config: ChatMethods["server.getConfig"]["output"],
) {
  if (!config.environment.capabilities.threadRestartContinuation)
    throw new HostUpdateBusyError(
      "This backend needs an idle update before it supports safe continuation.",
    );
  const runs: UpdatePause["runs"] = [];
  for (const projection of projections) {
    const { thread } = projection;
    const live = projection.runs.filter((run) =>
      ["running", "waiting", "starting", "queued"].includes(run.status),
    );
    if (!live.length) continue;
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
    const decision = projection.runtimeRequests.find(blockingUpdateDecision);
    if (decision) throw updateDecisionError(projection, config.environment.environmentId, decision);
    for (const work of store.all("work")) {
      const source = store.get(`work-source:${work.id}`);
      const belongs =
        (source?.environmentId === config.environment.environmentId &&
          source.threadId === thread.id) ||
        store
          .get(`workers:${work.id}`, [])
          .some(
            (worker) =>
              worker.environmentId === config.environment.environmentId &&
              worker.threadId === thread.id,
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
      if (store.get(`stopped-run:${run.id}`))
        throw new HostUpdateBusyError("Waiting for an explicit stop to finish before updating.");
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
        throw new HostUpdateBusyError(
          "Waiting for active work to save a resumable provider session.",
        );
      runs.push({ threadId: thread.id, runId: run.id });
    }
  }
  return runs;
}
