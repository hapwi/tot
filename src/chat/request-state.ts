import type { ChatProjection, ChatRuntimeRequest } from "./contracts.ts";

/** A message-based question can be answered in a later turn; it does not hold the provider. */
export function blocksChatRun(
  request: Pick<ChatRuntimeRequest, "kind" | "status" | "responseCapability">,
) {
  return (
    request.status === "pending" &&
    !(request.kind === "user_input" && request.responseCapability?.type === "message")
  );
}

/** Retain old questions in history without letting them override a newer user conversation. */
export function chatNeedsInput(
  projection: Pick<ChatProjection, "runtimeRequests" | "messages"> | null | undefined,
  incomingMessageId?: string,
) {
  if (!projection) return false;
  const incoming =
    incomingMessageId && !projection.messages.some((message) => message.id === incomingMessageId);
  let latestUserAt = -Infinity;
  for (const message of projection.messages)
    if (message.role === "user" && message.createdBy !== "agent") {
      const at = Date.parse(message.createdAt);
      if (Number.isFinite(at)) latestUserAt = Math.max(latestUserAt, at);
    }
  return projection.runtimeRequests.some((request) => {
    if (request.status !== "pending") return false;
    if (blocksChatRun(request)) return true;
    if (incoming) return false;
    const at = Date.parse(request.createdAt);
    return !Number.isFinite(at) || latestUserAt <= at;
  });
}
