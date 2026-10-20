import { attachTaskReference, parseTaskReference, taskMessage } from "@tot/lib/task-context";
import type { TaskReference } from "@tot/lib/api";

const taskDrafts = new Map<string, TaskReference | null>();
const taskListeners = new Set<() => void>();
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
  for (const listener of taskListeners) listener();
}
const taskRuns = new Map<string, TaskReference>();
export function rememberTotTask(runId: string, text: string) {
  const { reference } = taskMessage(text);
  if (reference) {
    taskRuns.set(runId, reference);
    if (taskRuns.size > 600) taskRuns.delete(taskRuns.keys().next().value!);
  }
}
/** The task a message names, or the one remembered for its run. */
export function messageTotTask(text: string, runId?: string | null) {
  return taskMessage(text).reference ?? (runId ? taskRuns.get(runId) : null);
}
export function totOutgoingTask(threadId: string, text: string) {
  return attachTaskReference(text, readTotTask(threadId));
}
