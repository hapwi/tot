import { attachTaskReference, parseTaskReference, taskMessage } from "@tot/lib/task-context";
import type { TaskReference } from "@tot/lib/api";

const taskDrafts = new Map<string, TaskReference | null>();
const taskListeners = new Set<() => void>();
let taskVersion = 0;
export const totTaskVersion = () => taskVersion;
function taskChanged() {
  taskVersion++;
  for (const listener of taskListeners) listener();
}
const taskKey = (threadId: string) => `tot-task-reference:${threadId}`;
export function subscribeTotTask(listener: () => void) {
  taskListeners.add(listener);
  return () => {
    taskListeners.delete(listener);
  };
}
export function readTotTask(threadId: string): TaskReference | null {
  if (!taskDrafts.has(threadId)) {
    let reference: TaskReference | null = null;
    try {
      reference = parseTaskReference(JSON.parse(localStorage.getItem(taskKey(threadId)) ?? "null"));
    } catch {}
    taskDrafts.set(threadId, reference);
  }
  return taskDrafts.get(threadId) ?? null;
}
export function setTotTask(threadId: string, reference: TaskReference | null) {
  taskDrafts.set(threadId, reference);
  try {
    if (reference) localStorage.setItem(taskKey(threadId), JSON.stringify(reference));
    else localStorage.removeItem(taskKey(threadId));
  } catch {}
  taskChanged();
}
const taskRuns = new Map<string, TaskReference>();
export type TotTaskLive = {
  reference: TaskReference;
  status: string;
  working: boolean;
  label: string;
  runs: string[];
  latestRun: string | null;
};
const liveTasks = new Map<string, TotTaskLive>();
const liveRuns = new Map<string, string>();
const runOrdinal = (runId: string) => Number(/:ordinal:(\d+)$/.exec(runId)?.[1] ?? -1);
/** The shell's current tasks, each with the chat runs whose replies are about it. */
export function setTotTaskContext(tasks: TotTaskLive[]) {
  liveTasks.clear();
  liveRuns.clear();
  for (const value of tasks) {
    const reference = parseTaskReference(value.reference);
    if (!reference || !Array.isArray(value.runs)) continue;
    const task = { ...value, reference, runs: value.runs.filter((run) => typeof run === "string") };
    const latestRun = task.runs.reduce<string | null>(
      (latest, run) => (!latest || runOrdinal(run) > runOrdinal(latest) ? run : latest),
      null,
    );
    liveTasks.set(task.reference.taskId, { ...task, latestRun });
    for (const run of task.runs) liveRuns.set(run, task.reference.taskId);
  }
  taskChanged();
}
/** What a message is about, with live status only on the task's latest reply. */
export function liveTotTask(text: string, runId?: string | null) {
  const reference = messageTotTask(text, runId);
  const live = liveTasks.get(reference?.taskId ?? (runId ? (liveRuns.get(runId) ?? "") : ""));
  const task = reference ?? live?.reference ?? null;
  return task ? { reference: task, live: live && live.latestRun === runId ? live : null } : null;
}
export function rememberTotTask(runId: string, text: string) {
  const { reference } = taskMessage(text);
  if (reference) {
    taskRuns.set(runId, reference);
    if (taskRuns.size > 600) taskRuns.delete(taskRuns.keys().next().value!);
  }
}
/** The task a message names, or the one remembered for its run. */
export function messageTotTask(text: string, runId?: string | null) {
  return (
    taskMessage(text).reference ??
    (runId ? (taskRuns.get(runId) ?? liveTasks.get(liveRuns.get(runId) ?? "")?.reference) : null)
  );
}
export function totOutgoingTask(threadId: string, text: string) {
  return attachTaskReference(text, readTotTask(threadId));
}
