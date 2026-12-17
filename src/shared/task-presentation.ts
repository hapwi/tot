import type { WorkSummaryItem } from "../../native-viewers/src/lib/api.ts";

export const taskFinished = (item: WorkSummaryItem) =>
  !item.isWorking && !item.blocked && (item.state === "done" || item.state === "shipped");
export const taskVisible = (item: WorkSummaryItem, _now: number) =>
  !item.dismissedAt && !taskFinished(item);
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

/** A saved unfinished request is history unless there is current execution or an actionable gate. */
export function taskTab(item: WorkSummaryItem, _now = Date.now(), current = true) {
  const working = item.isWorking ?? item.state === "working";
  if (
    !current ||
    item.dismissedAt ||
    ((item.state === "done" || item.state === "shipped") && !working && !item.blocked)
  )
    return "History";
  if (item.state === "queued") return "Up next";
  if (item.blocked) return "Active";
  if (working || item.state === "needs-input") return "Active";
  if (item.review || item.state === "ready-to-test") return "Active";
  if (["blocked", "failed", "budget-wait"].includes(item.state)) return "Active";
  if (item.state === "partial" && item.next) return "Active";
  return "History";
}

/** Finished tasks leave the live list; their receipts remain available by exact task identity. */
export const taskInList = (item: WorkSummaryItem) =>
  !taskFinished(item) && taskTab(item) !== "History";
