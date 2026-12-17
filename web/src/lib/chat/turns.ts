import type { Projection } from "./projection";
import type { Row } from "./timeline-rows";
import { isActivityItem } from "./activity.ts";
import { internalBackgroundItem } from "./background-visibility.ts";
import { taskMessage } from "../task-context.ts";
import { stripReplyLink } from "./reply-context.ts";
import { actAsReply } from "../persona-routing.ts";
import { workerUpdate } from "./worker-update.ts";

/** What Tot did across the runs of one turn, read from the projection rather than its replies. */
export type TurnWork = {
  /** Time spent across the turn's finished runs, not the wall-clock span between them. */
  elapsedMs: number;
  /** When the turn's first run was asked for. */
  at: string;
  running: boolean;
  failedRuns: number;
  counts: { commands: number; files: number; searches: number; tools: number };
};

/** Where a timeline row sits in the turn it belongs to. */
export type TurnMark = {
  /** First of Tot's rows after a message from you: it carries Tot's header. */
  head: boolean;
  /** A short message that only says what Tot is about to do; the reply after it carries the answer. */
  lead: boolean;
  /** Rows of the same turn share one key, so the header can describe all of them. */
  turn: string;
  /** The persona speaking in this turn, or null when it is Tot. */
  persona: string | null;
};

const UNFINISHED = new Set(["pending", "running", "waiting", "queued", "preparing", "starting"]);
/** A run that starts this long after the last one ended begins a new turn under its own header. */
const TURN_GAP_MS = 5 * 60_000;
const LEAD_LENGTH = 280;

function rowRunId(row: Row): string | null {
  if (row.kind === "message" || row.kind === "visual") return row.row.item.runId ?? null;
  if (row.kind === "activity") return row.rows[0]?.item.runId ?? null;
  return null;
}

/** Who wrote a reply: a persona's id, null for Tot, undefined for rows that are not replies. */
function rowSpeaker(row: Row): string | null | undefined {
  if (row.kind === "image-generation") return row.personaId ?? null;
  if (row.kind !== "message" || row.row.item.type !== "assistant_message") return undefined;
  return actAsReply(stripReplyLink(taskMessage(row.row.item.text).text))?.id ?? null;
}

const totRow = (row: Row) =>
  row.kind !== "optimistic" && !(row.kind === "message" && row.row.item.type === "user_message");

/**
 * Groups Tot's rows between two of your messages into one turn. Work that arrives later on its
 * own, such as a project reporting back, starts a new turn, and so does a reply from a different
 * speaker, so each persona answers under its own header.
 */
export function timelineTurns(rows: readonly Row[], projectionRuns: Projection["runs"] = []) {
  const byId = new Map(projectionRuns.map((run) => [String(run.id), run]));
  const marks = new Map<string, TurnMark>();
  const runs = new Map<string, Set<string>>();
  let turn: string | null = null;
  let lastRun: string | null = null;
  let speaker: string | null = null;
  let routine: string | null = null;
  for (const [index, row] of rows.entries()) {
    if (!totRow(row)) {
      turn = null;
      lastRun = null;
      routine = null;
      continue;
    }
    // A routine card is its execution's header; the replies gathered under it continue that
    // card without a header of their own, and the next unrelated reply starts a new turn.
    if (row.kind === "routine") {
      routine = row.key;
      continue;
    }
    if (row.kind === "message" && row.routine && routine) {
      marks.set(row.key, { head: false, lead: false, turn: routine, persona: null });
      continue;
    }
    if (routine) {
      routine = null;
      turn = null;
      lastRun = null;
    }
    if (row.kind === "message" && row.row.item.type === "assistant_message" &&
        workerUpdate(row.row.item.messageId, row.row.item.text)) {
      turn = null;
      lastRun = null;
      continue;
    }
    const said = rowSpeaker(row);
    if (said !== undefined && said !== speaker) {
      turn = null;
      speaker = said;
    }
    const runId = rowRunId(row);
    if (turn && runId && lastRun && runId !== lastRun) {
      const ended = Date.parse(String(byId.get(lastRun)?.completedAt ?? ""));
      const requested = Date.parse(String(byId.get(runId)?.requestedAt ?? ""));
      if (requested - ended > TURN_GAP_MS) turn = null;
    }
    if (runId) lastRun = runId;
    const head = turn === null;
    if (head) {
      turn = row.key;
      if (said === undefined) speaker = null;
    }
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
      rowSpeaker(next) === speaker &&
      leadText(stripReplyLink(taskMessage(row.row.item.text).text));
    marks.set(row.key, { head, lead: Boolean(lead), turn: turn!, persona: speaker });
  }
  return { marks, runs };
}

const leadText = (text: string) => {
  const trimmed = text.trim();
  return (
    trimmed.length > 0 && trimmed.length <= LEAD_LENGTH && !/\n\s*\n|^\s*[-*#>|`]/m.test(trimmed)
  );
};

type WorkCounts = TurnWork["counts"];
const emptyCounts = (): WorkCounts => ({ commands: 0, files: 0, searches: 0, tools: 0 });

export function indexTurnWork(items: Projection["visibleTurnItems"], runs: Projection["runs"]) {
  const runsById = new Map(runs.map((run) => [String(run.id), run]));
  const countsByRun = new Map<string, WorkCounts>();
  for (const { item } of items) {
    if (!item.runId || !isActivityItem(item) || internalBackgroundItem(item)) continue;
    const id = String(item.runId);
    let counts = countsByRun.get(id);
    if (!counts) {
      counts = emptyCounts();
      countsByRun.set(id, counts);
    }
    if (item.type === "command_execution") counts.commands++;
    else if (item.type === "file_change") counts.files += Math.max(item.changes?.length ?? 0, 1);
    else if (item.type === "file_search" || item.type === "web_search") counts.searches++;
    else if (item.type === "dynamic_tool") counts.tools++;
  }
  return (runIds: ReadonlySet<string>): TurnWork | null => {
    const own: Projection["runs"][number][] = [];
    const counts = emptyCounts();
    for (const id of runIds) {
      const run = runsById.get(id);
      if (run) own.push(run);
      const activity = countsByRun.get(id);
      if (!activity) continue;
      counts.commands += activity.commands;
      counts.files += activity.files;
      counts.searches += activity.searches;
      counts.tools += activity.tools;
    }
    return own.length ? summarizeTurnWork(own, counts) : null;
  };
}

function summarizeTurnWork(own: Projection["runs"], counts: WorkCounts): TurnWork {
  const running = own.some((run) => UNFINISHED.has(String(run.status)));
  const ownById = new Map(own.map((run) => [run.id, run]));
  const recovered = new Set<string>();
  for (const run of own) {
    if (run.status !== "completed") continue;
    let previous = run.restartContinuationOfRunId;
    while (previous && !recovered.has(previous)) {
      recovered.add(previous);
      previous = ownById.get(previous)?.restartContinuationOfRunId;
    }
  }
  const failedRuns = own.filter((run) => run.status === "failed" && !recovered.has(run.id)).length;
  let elapsedMs = 0;
  for (const run of own) {
    // Background wakes inherit workStartedAt from earlier runs, including the idle gap.
    const ms = Date.parse(String(run.completedAt ?? "")) - Date.parse(String(run.startedAt ?? ""));
    if (Number.isFinite(ms) && ms > 0) elapsedMs += ms;
  }
  return {
    at: own.map((run) => String(run.requestedAt)).sort()[0]!,
    elapsedMs,
    running,
    failedRuns,
    counts,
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
