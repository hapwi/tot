export const PROJECT_UPDATE_PREFIX = "[[tot-project-update]]\n";

export function projectWorkerUpdateKind(message: {
  createdBy?: string | null;
  creationSource?: string | null;
  notification?: { source: { kind?: string | null }; outcome: string; projectUpdate?: unknown } | null;
} | undefined) {
  const notice = message?.notification;
  if (message?.createdBy !== "agent" || message.creationSource !== "server" ||
      notice?.source.kind !== "delegated_task" || notice.outcome !== "updated") return undefined;
  return notice.projectUpdate === "coordination" || notice.projectUpdate === "report" || notice.projectUpdate === "note"
    ? notice.projectUpdate : undefined;
}
