import type { WorkSummaryItem } from "../../web/src/lib/api.ts";

export const DONE_RETENTION_MS = 2 * 60_000;
export const taskFinished = (item: WorkSummaryItem) =>
  !item.isWorking && !item.blocked && (item.state === "done" || item.state === "shipped");
export const taskVisible = (item: WorkSummaryItem, now: number) =>
  !item.dismissedAt &&
  (!taskFinished(item) ||
    (!item.userAcceptedAt &&
      now - Date.parse(item.finishedAt ?? item.updatedAt) < DONE_RETENTION_MS));
export const taskMatches = (
  item: Pick<
    WorkSummaryItem,
    "id" | "title" | "project" | "label" | "reason" | "next" | "activity"
  >,
  query: string,
) =>
  [item.id, item.title, item.project, item.label, item.reason, item.next, item.activity]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .includes(query.toLowerCase());

export const recentTask = (item: WorkSummaryItem, now: number) =>
  now - Date.parse(item.updatedAt) < 24 * 60 * 60_000;

/** A saved unfinished request is history unless there is current execution or an actionable gate. */
export function taskTab(item: WorkSummaryItem, now = Date.now(), current = true) {
  const working = item.isWorking ?? item.state === "working";
  if (
    !current ||
    item.dismissedAt ||
    ((item.state === "done" || item.state === "shipped") && !working && !item.blocked)
  )
    return "History";
  if (working || item.state === "needs-input") return "Active";
  if (item.review || item.state === "ready-to-test") return "Active";
  if (!recentTask(item, now)) return "History";
  if (["blocked", "failed", "budget-wait"].includes(item.state)) return "Active";
  if (item.state === "queued") return "Up next";
  return "History";
}
