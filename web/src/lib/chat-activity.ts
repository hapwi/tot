import type { Activity, ChatMessage, Work } from "./api";
import type { LiveThread } from "./live-thread";

export type ChatActivityPhase = "sending" | "starting" | "queued" | "working";

/** Acknowledge local input without claiming that a provider run has started. */
export function chatActivityPhase(
  working: boolean,
  echoes: readonly ChatMessage[],
  works: readonly Work[],
): ChatActivityPhase | null {
  if (working) return "working";
  if (echoes.some((message) => message.localDelivery === "sending")) return "sending";
  // The HTTP receipt may arrive before the transcript/work stream catches up.
  if (echoes.some((message) => message.localDelivery === "accepted")) return "starting";
  // Work is newest first. Historical queued requests must not animate an idle chat.
  const pending = works.find((work) => work.source?.backend === "tot-t3");
  if (
    !pending ||
    pending.error ||
    !["sending", "queued", "starting", "preparing"].includes(pending.status)
  )
    return null;
  if (pending.status === "queued" && pending.execution?.phase !== "queued") return null;
  return pending.status === "queued" ? "queued" : "starting";
}

const toolLabels: Record<string, string> = {
  "tot context": "Look up context",
  "tot route": "Start or continue project work",
  "tot route receipt": "Check project handoff",
  "tot open": "Open work area",
  "tot open receipt": "Check opened work area",
  "tot progress": "Update progress",
  "tot worker activity": "Check worker progress",
  "tot outcome": "Record project result",
  "tot remember": "Save project knowledge",
};

export function chatActivityLabel(item: Activity) {
  return toolLabels[item.title.replaceAll("_", " ").toLowerCase()] ?? item.title;
}

/** T3 retires local dispatch when this exact submission is projected, even if HTTP is still pending. */
export function chatSubmissionAcknowledged(
  id: string,
  works: readonly Work[],
  echoes: readonly ChatMessage[],
  thread?: LiveThread,
) {
  // Tot's own thread stream names the run that accepted this message as soon as the backend starts it.
  if (thread?.acks.includes(id)) return true;
  const work = works.find((work) => work.id === id);
  if (
    work &&
    (work.run_id ||
      work.error ||
      ["completed", "failed", "interrupted", "cancelled", "blocked"].includes(work.status))
  )
    return true;
  return echoes.some(
    (message) =>
      (message.localRequestId ?? message.id) === id && message.localDelivery === "unconfirmed",
  );
}
