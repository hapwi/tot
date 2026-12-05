import type { OrchestrationV2Run, OrchestrationV2ThreadProjection } from "@t3tools/contracts";

export function isAutomaticCompletionRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  run: OrchestrationV2Run,
): boolean {
  return projection.messages.some(
    (message) => message.id === run.userMessageId && message.delegatedCompletion !== undefined,
  );
}

export function queuedRunsInDeliveryOrder(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
): ReadonlyArray<OrchestrationV2Run> {
  const queued = projection.runs.filter((run) => run.status === "queued");
  const messages = new Map(projection.messages.map((message) => [message.id, message]));
  const prioritizeProjectChat = queued[0]?.threadId.startsWith("tot-project-bot:") &&
    queued.some((run) => messages.get(run.userMessageId)?.createdBy === "user");
  const deliveryPriority = (run: OrchestrationV2Run) => {
    const message = messages.get(run.userMessageId);
    if (message?.delegatedCompletion !== undefined) return 0;
    const notification = message?.notification;
    if (prioritizeProjectChat && message?.createdBy === "agent" && message.creationSource === "server" &&
        notification?.source.kind === "delegated_task" && notification.outcome === "updated" &&
        (notification.projectUpdate === "report" || notification.projectUpdate === "coordination"))
      return 2;
    return 1;
  };
  return queued.toSorted((left, right) =>
    deliveryPriority(left) - deliveryPriority(right) ||
    (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal) ||
    left.ordinal - right.ordinal,
  );
}
