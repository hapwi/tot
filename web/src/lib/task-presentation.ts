import type { TaskReference, WorkSummaryItem } from "./api.ts";

export {
  taskFinished,
  taskVisible,
  taskTab,
  taskInList,
} from "../../../src/shared/task-presentation.ts";
export const taskWorking = (item: WorkSummaryItem) => item.isWorking ?? item.state === "working";
export const taskBlocked = (item: WorkSummaryItem) =>
  item.blocked || ["blocked", "needs-input", "budget-wait"].includes(item.state);
export const taskStatus = (item: WorkSummaryItem) =>
  item.state === "failed" ? "failed" : taskBlocked(item) ? "blocked" : item.state;
/** Compact wording comes from the recorded gate, never from guessing at a blocker description. */
export function taskListStatus(item: WorkSummaryItem, _now = Date.now()) {
  // Live work outranks a remembered status such as "In review", so the icon, the section and the
  // counts agree that someone is working on it. The remembered status returns when the work stops.
  if (
    item.issue &&
    !item.isWorking &&
    !item.blocked &&
    ["Filed", "Closed issue"].includes(item.label)
  )
    return { state: item.state, label: item.label };
  if (item.state === "queued")
    return { state: "queued" as const, label: item.statusOverride ? item.label : "Queued" };
  if (item.blocked && ["done", "shipped"].includes(item.state))
    return { state: "blocked" as const, label: "Blocked" };
  if (taskWorking(item) && !taskBlocked(item) && item.state !== "failed")
    return item.state === "checking"
      ? { state: "checking" as const, label: "Checking" }
      : { state: "working" as const, label: "Working" };
  if (item.statusOverride) return { state: item.state, label: item.label };
  if (!taskWorking(item) && item.state === "checking")
    return { state: "checking" as const, label: "Result available" };
  if (!taskWorking(item) && item.state === "working")
    return { state: "working" as const, label: "Not running" };
  const labels = {
    failed: "Failed",
    held: "On hold",
    "budget-wait": "Provider limit",
    working: "Working",
    checking: "Checking",
    queued: "Queued",
    partial: "Needs follow-up",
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
