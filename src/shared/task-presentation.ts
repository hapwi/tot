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
