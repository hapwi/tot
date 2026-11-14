import type { TaskReference, WorkSummaryItem } from "./api.ts";

export {
  DONE_RETENTION_MS,
  taskFinished,
  taskVisible,
} from "../../../src/shared/task-presentation.ts";
export const taskWorking = (item: WorkSummaryItem) => item.isWorking ?? item.state === "working";
export const taskBlocked = (item: WorkSummaryItem) =>
  item.blocked || ["blocked", "needs-input", "budget-wait"].includes(item.state);
export const taskStatus = (item: WorkSummaryItem) =>
  item.state === "failed" ? "failed" : taskBlocked(item) ? "blocked" : item.state;
/** Compact wording comes from the recorded gate, never from guessing at a blocker description. */
export function taskListStatus(item: WorkSummaryItem, now = Date.now()) {
  // Live work outranks a remembered status such as "In review", so the icon, the section and the
  // counts agree that someone is working on it. The remembered status returns when the work stops.
  if (taskWorking(item) && !taskBlocked(item) && item.state !== "failed")
    return item.state === "checking"
      ? { state: "checking" as const, label: "Checking" }
      : { state: "working" as const, label: "Working" };
  if (item.statusOverride) return { state: item.state, label: item.label };
  if (!taskWorking(item) && item.state === "checking")
    return { state: "checking" as const, label: "Result available" };
  if (!taskWorking(item) && item.state === "working")
    return { state: "working" as const, label: "Not running" };
  if (!taskWorking(item) && item.state === "queued" && !recentTask(item, now))
    return { state: "queued" as const, label: "Not started" };
  const labels = {
    failed: "Failed",
    held: "On hold",
    "budget-wait": "Provider limit",
    working: "Working",
    checking: "Checking",
    queued: "Queued",
    partial: "In progress",
    blocked: "Blocked",
    "needs-input": "Waiting for you",
    "ready-to-test": "Waiting for review",
    done: "Done",
    shipped: "Shipped",
  };
  if (item.state === "failed" || item.state === "held" || item.state === "budget-wait")
    return { state: item.state, label: labels[item.state] };
  if (item.state === "needs-input") return { state: item.state, label: "Waiting for you" };
  if (!taskWorking(item) && (item.review || item.state === "ready-to-test"))
    return { state: "ready-to-test" as const, label: "Waiting for review" };
  return { state: item.state, label: labels[item.state] };
}

const recentTask = (item: WorkSummaryItem, now: number) =>
  now - Date.parse(item.updatedAt) < 24 * 60 * 60_000;

/** A saved unfinished request is history unless there is current execution or an actionable gate. */
export function taskTab(item: WorkSummaryItem, now = Date.now(), current = true) {
  if (
    !current ||
    item.dismissedAt ||
    ((item.state === "done" || item.state === "shipped") && !taskWorking(item) && !item.blocked)
  )
    return "History";
  if (taskWorking(item) || item.state === "needs-input") return "Active";
  if (item.review || item.state === "ready-to-test") return "Active";
  if (!recentTask(item, now)) return "History";
  if (["blocked", "failed", "budget-wait"].includes(item.state)) return "Active";
  if (item.state === "queued") return "Up next";
  return "History";
}
export const taskReference = (item: WorkSummaryItem): TaskReference => ({
  taskId: item.id,
  workIds: item.workIds,
  projectId: item.projectId,
  project: item.project,
  title: item.current ?? item.title,
  threadIds: item.threads.map((thread) => thread.threadId),
});

/** Preserve plain cleanup reasons from hosts predating structured remaining scope. */
export const taskRemaining = (item: Pick<WorkSummaryItem, "remaining">) =>
  item.remaining.map((entry) => (typeof entry === "string" ? { title: entry, gate: "" } : entry));
