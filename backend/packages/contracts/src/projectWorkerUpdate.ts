export const PROJECT_UPDATE_PREFIX = "[[tot-project-update]]\n";

export function stripProjectUpdatePrefix(text: string, streaming = false) {
  if (text.startsWith(PROJECT_UPDATE_PREFIX))
    return text.slice(PROJECT_UPDATE_PREFIX.length).replace(/^\r?\n/, "");
  return streaming && PROJECT_UPDATE_PREFIX.startsWith(text) ? "" : text;
}

export function projectWorkerUpdateKind(message: {
  createdBy?: string | null;
  creationSource?: string | null;
  notification?: { source: { kind?: string | null }; outcome: string; projectUpdate?: unknown } | null | undefined;
} | undefined) {
  const notice = message?.notification;
  if (message?.createdBy !== "agent" || message.creationSource !== "server" ||
      notice?.source.kind !== "delegated_task" || notice.outcome !== "updated") return undefined;
  return notice.projectUpdate === "coordination" || notice.projectUpdate === "report" || notice.projectUpdate === "note" || notice.projectUpdate === "progress"
    ? notice.projectUpdate : undefined;
}
