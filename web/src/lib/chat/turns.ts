import type { Projection, TurnItem } from "./projection";
import type { Row } from "./timeline-rows";
import { isActivityItem } from "./activity.ts";
import { internalBackgroundItem } from "./background-visibility.ts";
import { taskMessage } from "../task-context.ts";
import { stripReplyLink } from "./reply-context.ts";

export type TurnStep = "done" | "failed" | "running";

/** What Tot did across the runs of one turn, read from the projection rather than its replies. */
export type TurnWork = {
  /** Time spent across the turn's finished runs, not the wall-clock span between them. */
  elapsedMs: number;
  /** When the turn's first run was asked for. */
  at: string;
  /** Start of the run in progress, if any. */
  runningSince: string | null;
  running: boolean;
  /** The step in progress, shown live while the turn runs. */
  current: TurnItem | null;
  counts: { commands: number; files: number; searches: number; tools: number; failed: number };
  steps: TurnStep[];
};

/** Where a timeline row sits in the turn it belongs to. */
export type TurnMark = {
  /** First of Tot's rows after a message from you: it carries Tot's header. */
  head: boolean;
  /** A short message that only says what Tot is about to do; the reply after it carries the answer. */
  lead: boolean;
  /** Rows of the same turn share one key, so the header can describe all of them. */
  turn: string;
};

const UNFINISHED = new Set(["pending", "running", "waiting", "queued", "preparing", "starting"]);
/** A run that starts this long after the last one ended begins a new turn under its own header. */
const TURN_GAP_MS = 5 * 60_000;
const STEPS_SHOWN = 14;
const LEAD_LENGTH = 280;

function rowRunId(row: Row): string | null {
  if (row.kind === "message" || row.kind === "visual") return row.row.item.runId ?? null;
  if (row.kind === "activity") return row.rows[0]?.item.runId ?? null;
  if (row.kind === "turn-live") return row.runId;
  return null;
}

const totRow = (row: Row) =>
  row.kind !== "optimistic" && !(row.kind === "message" && row.row.item.type === "user_message");

/**
 * Groups Tot's rows between two of your messages into one turn. Work that arrives later on its
 * own, such as a project reporting back, starts a new turn.
 */
export function timelineTurns(rows: readonly Row[], projectionRuns: Projection["runs"] = []) {
  const byId = new Map(projectionRuns.map((run) => [String(run.id), run]));
  const marks = new Map<string, TurnMark>();
  const runs = new Map<string, Set<string>>();
  let turn: string | null = null;
  let lastRun: string | null = null;
  for (const [index, row] of rows.entries()) {
    if (!totRow(row)) {
      turn = null;
      lastRun = null;
      continue;
    }
    const runId = rowRunId(row);
    if (turn && runId && lastRun && runId !== lastRun) {
      const ended = Date.parse(String(byId.get(lastRun)?.completedAt ?? ""));
      const requested = Date.parse(String(byId.get(runId)?.requestedAt ?? ""));
      if (requested - ended > TURN_GAP_MS) turn = null;
    }
    if (runId) lastRun = runId;
    const head = turn === null;
    if (head) turn = row.key;
    if (runId) {
      const set = runs.get(turn!) ?? new Set<string>();
      set.add(runId);
      runs.set(turn!, set);
    }
    const next = rows[index + 1];
    const lead =
      row.kind === "message" &&
      row.row.item.type === "assistant_message" &&
      !row.row.item.streaming &&
      next?.kind === "message" &&
      next.row.item.type === "assistant_message" &&
      next.row.item.runId === runId &&
      leadText(stripReplyLink(taskMessage(row.row.item.text).text));
    marks.set(row.key, { head, lead: Boolean(lead), turn: turn! });
  }
  return { marks, runs };
}

const leadText = (text: string) => {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= LEAD_LENGTH && !/\n\s*\n|^\s*[-*#>|`]/m.test(trimmed);
};

function step(item: TurnItem): TurnStep {
  if (UNFINISHED.has(item.status)) return "running";
  if (
    item.status === "failed" ||
    (item.type === "error" && !item.retry) ||
    (item.type === "command_execution" &&
      (item.outputIndicatesFailure === true || (item.exitCode ?? 0) !== 0))
  )
    return "failed";
  return "done";
}

/** Summarizes the visible work of a turn's runs. Internal bookkeeping never counts as work. */
export function turnWork(
  runIds: ReadonlySet<string>,
  items: Projection["visibleTurnItems"],
  runs: Projection["runs"],
): TurnWork | null {
  const own = runs.filter((run) => runIds.has(String(run.id)));
  if (!own.length) return null;
  const work = items
    .map(({ item }) => item)
    .filter(
      (item) =>
        item.runId &&
        runIds.has(String(item.runId)) &&
        isActivityItem(item) &&
        !internalBackgroundItem(item),
    );
  const counts = { commands: 0, files: 0, searches: 0, tools: 0, failed: 0 };
  for (const item of work) {
    if (item.type === "command_execution") counts.commands++;
    else if (item.type === "file_change") counts.files += Math.max(item.changes?.length ?? 0, 1);
    else if (item.type === "file_search" || item.type === "web_search") counts.searches++;
    else if (item.type === "dynamic_tool") counts.tools++;
    if (step(item) === "failed") counts.failed++;
  }
  const start = (run: (typeof own)[number]) =>
    String(run.workStartedAt ?? run.startedAt ?? run.requestedAt);
  const active = own.find((run) => UNFINISHED.has(String(run.status)) && run.startedAt);
  const running = own.some((run) => UNFINISHED.has(String(run.status)));
  let elapsedMs = 0;
  for (const run of own) {
    const ms = Date.parse(String(run.completedAt ?? "")) - Date.parse(start(run));
    if (Number.isFinite(ms) && ms > 0) elapsedMs += ms;
  }
  const current = running
    ? ([...work].reverse().find((item) => step(item) === "running") ?? null)
    : null;
  return {
    at: own.map((run) => String(run.requestedAt)).sort()[0]!,
    elapsedMs,
    runningSince: active ? start(active) : null,
    running,
    current,
    counts,
    steps: work.slice(-STEPS_SHOWN).map(step),
  };
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** "ran 2 commands, changed 1 file" — empty when the turn only talked. */
export function turnWorkSummary(work: TurnWork) {
  const { commands, files, searches, tools } = work.counts;
  return [
    searches && (searches === 1 ? "searched once" : `searched ${searches}×`),
    commands && `ran ${plural(commands, "command")}`,
    files && `changed ${plural(files, "file")}`,
    tools && `used ${plural(tools, "tool")}`,
  ]
    .filter(Boolean)
    .join(", ");
}
