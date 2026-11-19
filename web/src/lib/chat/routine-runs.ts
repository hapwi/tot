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
 * Places one card per routine execution and gathers that execution's own replies directly under
 * it. Unrelated rows keep their order. A run without replies yet sits at its start time; one
 * older than the loaded history is left for paging to reveal.
 */
export function withRoutineRuns(
  rows: readonly Row[],
  runs: readonly RoutineTimelineRun[],
  workOf: (messageId: string) => string | undefined,
): Row[] {
  if (!runs.length) return [...rows];
  const claimed = new Map<string, Row[]>();
  const owner = new Map<string, string>();
  for (const row of rows) {
    if (row.kind !== "message" || row.row.item.type !== "assistant_message") continue;
    const messageId = String(row.row.item.messageId);
    const run = routineRunOf(
      { id: messageId, workId: workOf(messageId), runId: row.row.item.runId },
      runs,
    );
    if (!run) continue;
    owner.set(row.key, run.id);
    claimed.set(run.id, [...(claimed.get(run.id) ?? []), { ...row, routine: run.id }]);
  }
  const firstTime = rows.map(rowTime).find((at) => at !== null) ?? null;
  const waiting = runs
    .filter((run) => !claimed.has(run.id))
    .filter((run) => {
      const at = Date.parse(run.scheduledFor);
      return routineRunActive(run) || firstTime === null || at >= firstTime;
    });
  const out: Row[] = [];
  const card = (run: RoutineTimelineRun): Row => ({
    key: `routine:${run.id}`,
    kind: "routine",
    run,
  });
  for (const row of rows) {
    const at = rowTime(row);
    while (waiting.length && at !== null && Date.parse(waiting[0]!.scheduledFor) < at)
      out.push(card(waiting.shift()!));
    const runId = owner.get(row.key);
    if (!runId) {
      out.push(row);
      continue;
    }
    const group = claimed.get(runId);
    if (!group) continue; // Already placed with its card.
    claimed.delete(runId);
    out.push(card(runs.find((run) => run.id === runId)!), ...group);
  }
  for (const run of waiting) out.push(card(run));
  return out;
}
