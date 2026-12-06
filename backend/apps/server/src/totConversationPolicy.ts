import { isRetiredTotGroupThread } from "@t3tools/shared/totGroupThread";

const creationMethods = new Set([
  "orchestration.launchThread",
  "orchestration.sendToThread",
  "projects.createNew",
  "projects.ensureScratch",
  "sourceControl.cloneRepository",
  "agentSessions.import",
  "projects.mutate",
  "server.importAcpRegistrySession",
]);

const preservedThreadCommands = new Set([
  "message.dispatch",
  "run.interrupt",
  "queued-message.promote-to-steer",
  "queue.resume",
  "queued-run.reorder",
  "queued-run.cancel",
  "queued-run.edit",
  "thread.user-input.dismiss",
  "thread.visit",
  "thread.mark-unread",
  "thread.pin.reorder",
  "thread.active.reorder",
  "runtime-request.respond",
  "thread.model-selection.set",
  "thread.runtime-mode.set",
  "thread.interaction-mode.set",
  "thread.metadata.update",
  "thread.pin",
  "thread.unpin",
  "thread.snooze",
  "thread.unsnooze",
]);

/** Policy for the Tot browser surface; regular T3 workers keep their own API. */
export function persistentConversationError(method: string, payload: unknown): string | null {
  if (typeof payload === "object" && payload !== null &&
      Object.entries(payload).some(([key, value]) =>
        /threadId$/i.test(key) && typeof value === "string" && isRetiredTotGroupThread(value)))
    return "This conversation is unavailable.";
  const reason = "Tot keeps one persistent conversation. Manage project work through Tot.";
  if (creationMethods.has(method)) return reason;
  if (method !== "orchestration.dispatchCommand") return null;
  if (typeof payload !== "object" || payload === null) return reason;
  const command = payload as Record<string, unknown>;
  if (typeof command.type !== "string" || !preservedThreadCommands.has(command.type)) return reason;
  // An authenticated user may answer an existing request in a persona or worker
  // thread. Native dispatch still verifies its exact request/thread and scope;
  // this neither creates threads nor makes their composers generally editable.
  if ((command.type === "runtime-request.respond" || command.type === "thread.user-input.dismiss") &&
      typeof command.threadId === "string" && command.threadId.length > 0) return null;
  if (typeof command.threadId !== "string" || !command.threadId.startsWith("tot-chat:"))
    return reason;
  return null;
}
