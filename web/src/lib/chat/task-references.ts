import { attachTaskReference, parseTaskReference, taskMessage } from "../task-context.ts";
import type { TaskReference, WorkSummaryState } from "../api.ts";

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
  status: WorkSummaryState;
  working: boolean;
  label: string;
  runs: string[];
};
const liveTasks = new Map<string, TotTaskLive>();
const liveRuns = new Map<string, string>();
const shownRuns = new Set<string>();
const runOrdinal = (runId: string) => Number(/:ordinal:(\d+)$/.exec(runId)?.[1] ?? -1);
/** The shell's current tasks, each with the chat runs whose replies are about it. */
export function setTotTaskContext(tasks: TotTaskLive[]) {
  liveTasks.clear();
  liveRuns.clear();
  for (const value of tasks) {
    const reference = parseTaskReference(value.reference);
    if (!reference || !Array.isArray(value.runs)) continue;
    const task = { ...value, reference, runs: value.runs.filter((run) => typeof run === "string") };
    liveTasks.set(reference.taskId, task);
    for (const run of task.runs) liveRuns.set(run, reference.taskId);
  }
  taskChanged();
}
/** What a message is about. Live status marks only the task's latest run that has a visible message. */
export function liveTotTask(text: string, runId?: string | null, messageId?: string | null) {
  const reference = messageTotTask(text, runId, messageId);
  const live = liveTasks.get(reference?.taskId ?? "");
  const task = reference ?? live?.reference ?? null;
  const latest = live?.runs
    .filter((run) => shownRuns.has(run))
    .reduce<string | null>(
      (best, run) => (!best || runOrdinal(run) > runOrdinal(best) ? run : best),
      null,
    );
  return task
    ? { reference: live?.reference ?? task, live: live && latest === runId ? live : null }
    : null;
}
const processed = new Map<string, string>();
const assistantTasks = new Map<string, { reference: TaskReference | null; inherit: boolean }>();
const suppressedRuns = new Set<string>();
const remember = <K, V>(map: Map<K, V>, key: K, value: V, limit: number) => {
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value!);
};
/** Reads each message once, in timeline order, so a task follows only the messages it was sent with. */
export function rememberTotTask(message: {
  id: string;
  runId?: string | null;
  role: string;
  text: string;
}) {
  const { id, runId, text } = message;
  const assistant = message.role === "assistant";
  if (assistant && runId && text.trim() && !shownRuns.has(runId)) {
    shownRuns.add(runId);
    if (shownRuns.size > 2000) shownRuns.delete(shownRuns.values().next().value!);
    queueMicrotask(taskChanged);
  }
  if (!runId || processed.get(id) === text) return;
  remember(processed, id, text, 4000);
  if (assistant) {
    if (!assistantTasks.has(id)) {
      const reference = taskRuns.get(runId) ?? null;
      remember(
        assistantTasks,
        id,
        { reference, inherit: !reference && !suppressedRuns.has(runId) },
        4000,
      );
    }
    return;
  }
  const { reference } = taskMessage(text);
  if (reference) {
    suppressedRuns.delete(runId);
    remember(taskRuns, runId, reference, 600);
  } else if (taskRuns.delete(runId)) suppressedRuns.add(runId);
}
/** The task a message names. Only an assistant reply may take the task its run was started for, or the shell's. */
export function messageTotTask(text: string, runId?: string | null, messageId?: string | null) {
  const own = taskMessage(text).reference;
  if (own || !runId || !messageId) return own;
  const reply = assistantTasks.get(messageId);
  if (!reply) return null;
  if (reply.reference) return reply.reference;
  return reply.inherit ? (liveTasks.get(liveRuns.get(runId) ?? "")?.reference ?? null) : null;
}
export function totOutgoingTask(threadId: string, text: string) {
  return attachTaskReference(text, readTotTask(threadId));
}
