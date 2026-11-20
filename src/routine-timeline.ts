import type { ReadStore } from "./store.ts";
import type { RoutineRun, Routine } from "./routines.ts";

/** How a routine occurrence reads in the conversation. Pending runs that never started are omitted. */
export type RoutineTimelineStatus =
  | "starting"
  | "running"
  | "confirming"
  | "succeeded"
  | "no-findings"
  | "failed"
  | "stopped";

export type RoutineTimelineRun = {
  /** The stable occurrence id; for Tot and project routines also the coordinating chat work id. */
  id: string;
  routineId: string;
  title: string;
  owner: { kind: "tot" } | { kind: "persona"; id: string } | { kind: "project"; id: string };
  trigger: "schedule" | "once" | "event";
  status: RoutineTimelineStatus;
  error: string | null;
  scheduledFor: string;
  finishedAt?: string;
  /** Chat work whose replies are this occurrence's findings. */
  workId: string | null;
  /** Tot chat runs that answered that work, for clients that see run ids rather than work ids. */
  runIds: string[];
  /** Exact chat message ids that belong to this occurrence (persona relays, project result facts). */
  messageIds: string[];
  /** Persona progress relays are numbered under the persona run that produced them. */
  messagePrefixes: string[];
};

const LIMIT = 30;
const WINDOW_MS = 14 * 24 * 60 * 60_000;
const ENDED = new Set(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);

/**
 * Recent routine executions with exact links to the chat messages they produced. Reads only
 * persisted occurrence, work and relay records; it never inspects or changes a run.
 */
export function routineTimeline(store: ReadStore, now = Date.now()): RoutineTimelineRun[] {
  let rows: { value: unknown }[];
  try {
    rows = store.db
      .prepare("SELECT value FROM tot_routine_runs ORDER BY scheduled_for DESC LIMIT ?")
      .all(LIMIT) as { value: unknown }[];
  } catch {
    // Hosts that have not created a schedule yet have no routine tables.
    return [];
  }
  const occurrences = rows.map((row) => JSON.parse(String(row.value)) as RoutineRun);
  if (!occurrences.length) return [];
  // Child completion turns are separate chat work. Follow their persisted source to include
  // the actual result even when the scheduling turn ended immediately after dispatch.
  const completionRuns = new Map<string, string[]>();
  const completionRows = store.db
    .prepare(
      `SELECT json_extract(s.value, '$.sourceWorkId') AS occurrence, w.run_id AS runId
     FROM settings s JOIN work w ON w.id = substr(s.key, length('chat-native-completion:') + 1)
     WHERE s.key GLOB 'chat-native-completion:*' AND w.run_id IS NOT NULL
       AND json_extract(s.value, '$.sourceWorkId') IN (${occurrences.map(() => "?").join(",")})`,
    )
    .all(...occurrences.map((run) => run.id));
  for (const row of completionRows) {
    const id = String(row.occurrence);
    completionRuns.set(id, [...(completionRuns.get(id) ?? []), String(row.runId)]);
  }
  const schedules = new Map<string, Routine["schedule"]["type"]>();
  const scheduleOf = (id: string) => {
    if (!schedules.has(id)) {
      const row = store.db.prepare("SELECT value FROM tot_routines WHERE id=?").get(id) as
        | { value: unknown }
        | undefined;
      schedules.set(
        id,
        row ? (JSON.parse(String(row.value)) as Routine).schedule.type : "interval",
      );
    }
    return schedules.get(id)!;
  };
  const runs: RoutineTimelineRun[] = [];
  for (const run of occurrences) {
    const at = Date.parse(run.scheduledFor);
    if (!Number.isFinite(at) || now - at > WINDOW_MS) continue;
    const persona = run.actAs ? store.get<string>(`act-as-routine:${run.id}`) : null;
    const work = run.actAs ? null : store.all("work", "id=?", run.id)[0];
    // Only executions: a dispatched Tot/project occurrence or a persona request that was sent.
    if (run.actAs ? !persona : !work) continue;
    const personaRuns = persona ? (store.get<string[]>(`act-as-runs:${persona}`) ?? []) : [];
    const outcome = persona ? store.get<string>(`act-as-outcome:${persona}`) : null;
    const messageIds = [
      ...(run.outcome?.messageId ? [run.outcome.messageId] : []),
      ...(run.outcome?.runId && run.actAs ? [`act-as-reply:${run.outcome.runId}`] : []),
      ...personaRuns.map((id) => `act-as-reply:${id}`),
    ];
    runs.push({
      id: run.id,
      routineId: run.routineId,
      title: run.title,
      owner: run.actAs
        ? { kind: "persona", id: run.actAs }
        : run.projectId && !run.event?.taskId
          ? { kind: "project", id: run.projectId }
          : { kind: "tot" },
      trigger: run.event ? "event" : scheduleOf(run.routineId) === "once" ? "once" : "schedule",
      status: displayStatus(run, work?.status ?? null, outcome),
      error: run.status === "failed" || run.status === "unconfirmed" ? run.error : null,
      scheduledFor: run.scheduledFor,
      ...(run.finishedAt && { finishedAt: new Date(run.finishedAt).toISOString() }),
      workId: work ? run.id : null,
      runIds: [...(work?.run_id ? [work.run_id] : []), ...(completionRuns.get(run.id) ?? [])],
      messageIds: [...new Set(messageIds)],
      messagePrefixes: personaRuns.map((id) => `act-as-progress:${id}:`),
    });
  }
  return runs.reverse();
}

function displayStatus(
  run: RoutineRun,
  work: string | null,
  personaOutcome: string | null,
): RoutineTimelineStatus {
  switch (run.status) {
    case "succeeded":
      return "succeeded";
    case "cancelled":
    case "skipped":
      return "stopped";
    case "unconfirmed":
      return "confirming";
    case "failed":
      // A persona that answered with nothing, or a turn the user stopped, did not fail.
      if (personaOutcome === "empty-reply") return "no-findings";
      if (work === "interrupted" || work === "cancelled") return "stopped";
      return "failed";
    default:
      // The saved status trails Tot's own turn between scheduler ticks; mirror its inspection.
      // A project occurrence is not finished when Tot's intake turn ends, so it keeps running.
      if (!run.actAs && !(run.projectId && !run.event?.taskId) && work && ENDED.has(work))
        return work === "completed"
          ? "succeeded"
          : work === "interrupted" || work === "cancelled"
            ? "stopped"
            : "failed";
      return run.status === "pending" ? "starting" : "running";
  }
}
