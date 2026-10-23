import type { TaskReference, WorkSummaryItem } from "./api.ts";

export {
  DONE_RETENTION_MS,
  taskFinished,
  taskVisible,
} from "../../../src/shared/task-presentation.ts";
export const taskWorking = (item: WorkSummaryItem) =>
  item.isWorking ?? (item.state === "working" || item.state === "checking");
export const taskBlocked = (item: WorkSummaryItem) =>
  item.blocked || ["blocked", "needs-input", "budget-wait"].includes(item.state);
export const taskStatus = (item: WorkSummaryItem) =>
  item.state === "failed" ? "failed" : taskBlocked(item) ? "blocked" : item.state;
export const taskReference = (item: WorkSummaryItem): TaskReference => ({
  taskId: item.id,
  workIds: item.workIds,
  projectId: item.projectId,
  project: item.project,
  title: item.title,
  threadIds: item.threads.map((thread) => thread.threadId),
});
