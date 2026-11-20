import type {
  RoutineTimelineRun,
  RoutineTimelineStatus,
} from "../../../../src/routine-timeline.ts";
import type { Row } from "./timeline-rows";

export type { RoutineTimelineRun };

const ACTIVE = new Set<RoutineTimelineStatus>(["starting", "running", "confirming"]);
export const routineRunActive = (run: Pick<RoutineTimelineRun, "status">) => ACTIVE.has(run.status);

/** Status words a routine card shows; failures keep their own wording and are never "done". */
export function routineStatusLabel(status: RoutineTimelineStatus) {
  switch (status) {
    case "starting":
      return "Starting";
    case "running":
      return "Running";
    case "confirming":
      return "Confirming result";
    case "succeeded":
      return "Completed";
    case "no-findings":
      return "No findings";
    case "failed":
      return "Failed";
    case "stopped":
      return "Stopped";
  }
}

/** The occurrence a message belongs to, from exact persisted links only. */
export function routineRunOf(
  message: { id: string; workId?: string | null; runId?: string | null },
  runs: readonly RoutineTimelineRun[],
) {
  const { id, workId, runId } = message;
  return (
    runs.find(
      (run) =>
        run.messageIds.includes(id) ||
        run.messagePrefixes.some((prefix) => id.startsWith(prefix)) ||
        (workId != null && run.workId === workId) ||
        (runId != null && run.runIds.includes(runId)),
    ) ?? null
  );
}

function rowTime(row: Row) {
  const value =
    row.kind === "optimistic"
      ? row.message.submittedAt
      : row.kind === "message" || row.kind === "visual"
        ? row.row.item.startedAt
        : row.kind === "activity"
          ? row.rows[0]?.item.startedAt
          : undefined;
  const at = Date.parse(String(value ?? ""));
  return Number.isFinite(at) ? at : null;
}

/**
 * Places each active card before its first note and each terminal card after its findings.
 * All messages keep their original order. A run without replies yet sits at its start time; one
 * older than the loaded history is left for paging to reveal.
 */
export function withRoutineRuns(
  rows: readonly Row[],
  runs: readonly RoutineTimelineRun[],
  workOf: (messageId: string) => string | undefined,
): Row[] {
  if (!runs.length) return [...rows];
  const positions = new Map<string, { first: number; last: number }>();
  const messages = rows.map((row, index) => {
    if (row.kind !== "message" || row.row.item.type !== "assistant_message") return row;
    const id = String(row.row.item.messageId);
    const run = routineRunOf({ id, workId: workOf(id), runId: row.row.item.runId }, runs);
    if (!run) return row;
    positions.set(run.id, { first: positions.get(run.id)?.first ?? index, last: index });
    return { ...row, routine: run.id };
  });
  const times = rows.map(rowTime);
  const earliest = times.find((at) => at !== null);
  const insertions = new Map<number, Row[]>();
  for (const run of runs) {
    const active = routineRunActive(run);
    const position = positions.get(run.id);
    const at = Date.parse((!active && run.finishedAt) || run.scheduledFor);
    if (!position && !active && earliest != null && at < earliest) continue;
    const next = times.findIndex((time) => time !== null && time > at);
    const chronological = next < 0 ? rows.length : next;
    const index = position
      ? active
        ? position.first
        : Math.max(position.last + 1, chronological)
      : chronological;
    const cards = insertions.get(index) ?? [];
    cards.push({ key: `routine:${run.id}`, kind: "routine", run });
    insertions.set(index, cards);
  }
  return [
    ...messages.flatMap((row, i) => [...(insertions.get(i) ?? []), row]),
    ...(insertions.get(rows.length) ?? []),
  ];
}
