// Protocol fixture for host tests. Not packaged as a client.
// What changed in Tot's threads while the user was away, from their native run state and open
// pending inputs; nothing is inferred.
import type { Agent, PendingInput, WorkSummaryState } from "../../native-viewers/src/lib/api.ts";

export type OutcomeLink =
  | { kind: "pull-request"; url: string; label: string; detail: string; title: string }
  | { kind: "shipment"; url: string; label: string };

export type TaskOutcome = {
  taskId: string;
  title: string;
  project: string;
  state: WorkSummaryState;
  /** Readiness in the user's words, from the service's own task state. */
  status: string;
  /** Present only when shipping is in question; a shipment needs a verified receipt. */
  shipment: string | null;
  changed: string | null;
  /** Decisions, checks and questions that wait on the user. */
  waiting: string[];
  /** Unfinished scope that does not need the user now. */
  remaining: string[];
  links: OutcomeLink[];
  /** A question, decision or approval blocks progress until the user answers it. */
  needsYou: boolean;
  /** The task's own output to open in the work area, if one is recorded. */
  output: OutcomeOutput | null;
};

/**
 * Recorded output only: a result preview the service registered for this task, or the accepted
 * worker's own workspace changes when the task produced reviewable code. Never a guessed URL.
 */
export type OutcomeOutput =
  | { kind: "preview"; id: string; title: string }
  | { kind: "changes"; projectId: string; threadId: string; title: string };

/** One short state in catch-up rows; shipment and decision details stay in the disclosure. */
export function catchUpStatus(outcome: Pick<TaskOutcome, "needsYou" | "state" | "status">) {
  if (outcome.needsYou) return "Needs you";
  if (outcome.state === "done") return "Done";
  if (outcome.state === "shipped") return "Shipped";
  if (["failed", "blocked"].includes(outcome.state)) return "Needs attention";
  if (outcome.state === "ready-to-test") return "Ready for review";
  return outcome.status;
}

function summaryLinks(text: string) {
  let output = "",
    cursor = 0,
    start = -1;
  for (let index = 0; index < text.length; index++) {
    if (start < 0 && text[index] === "[") start = index;
    if (start < 0 || text[index] !== "]") continue;
    if (text[index + 1] === "(") {
      const end = text.indexOf(")", index + 2);
      if (end < 0) break;
      const from = start > cursor && text[start - 1] === "!" ? start - 1 : start;
      output += text.slice(cursor, from) + text.slice(start + 1, index);
      cursor = end + 1;
      index = end;
    }
    start = -1;
  }
  return output + text.slice(cursor);
}

/** One readable paragraph without Markdown furniture. */
export function plainSummary(text: string | null | undefined, limit = 220) {
  for (const part of String(text ?? "").split(/\n\s*\n/)) {
    if (/^\s*#{1,6}\s[^\n]*$/.test(part)) continue;
    const block = summaryLinks(part)
      .replace(/^\s*(?:[#>]+|[-*+]|\d+\.)\s*/gm, "")
      .replace(/[*_`]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (block) return block.length > limit ? `${block.slice(0, limit - 1).trimEnd()}…` : block;
  }
  return null;
}

export type CatchUpEntry = { id: string; signature: string; outcome: TaskOutcome };
/**
 * Persisted per host and conversation and shared by every Tot document on this device: what has
 * been seen, the catch-up still open, and when the user was last here.
 */
export type ReturnRecord = { acked: Record<string, string>; shown?: string[]; seenAt?: number };

const RANK: Partial<Record<WorkSummaryState, number>> = {
  "needs-input": 0,
  failed: 2,
  done: 3,
};
const FAILED_RUNS = new Set(["failed", "interrupted", "cancelled"]);

/**
 * News from Tot's own top-level threads, read from their native run state: a finished or failed
 * run, or a thread waiting on the user's answer or approval. Running threads are not news.
 */
export function threadNews(
  agents: readonly Pick<
    Agent,
    | "threadId"
    | "environmentId"
    | "title"
    | "projectTitle"
    | "status"
    | "runId"
    | "completedAt"
    | "ownedByTot"
    | "parentThreadId"
    | "attention"
  >[],
  pending: readonly Pick<PendingInput, "threadId">[],
): CatchUpEntry[] {
  return agents.flatMap((agent) => {
    if (!agent.ownedByTot || agent.parentThreadId) return [];
    const asks = !!agent.attention || pending.some((input) => input.threadId === agent.threadId);
    const state: WorkSummaryState | null = asks
      ? "needs-input"
      : agent.status === "completed"
        ? "done"
        : FAILED_RUNS.has(agent.status)
          ? "failed"
          : null;
    if (!state) return [];
    const id = `${agent.environmentId ?? ""}:${agent.threadId}`;
    return [
      {
        id,
        signature: [state, agent.runId ?? "", agent.completedAt ?? "", agent.attention ?? ""].join("|"),
        outcome: {
          taskId: id,
          title: agent.title,
          project: agent.projectTitle ?? "",
          state,
          status: asks ? "Needs you" : state === "done" ? "Finished" : "Needs attention",
          shipment: null,
          changed: null,
          waiting: asks ? [agent.attention === "approval" ? "Approval needed" : "Question waiting"] : [],
          remaining: [],
          links: [],
          needsYou: asks,
          output: null,
        },
      },
    ];
  });
}

/** Unacknowledged news, decisions first. Each thread appears once, with its current state. */
export function catchUpEntries(
  news: readonly CatchUpEntry[],
  record: ReturnRecord,
  only?: ReadonlySet<string>,
): CatchUpEntry[] {
  return news
    .filter((entry) => (!only || only.has(entry.id)) && record.acked[entry.id] !== entry.signature)
    .sort(
      (a, b) =>
        Number(b.outcome.needsYou) - Number(a.outcome.needsYou) ||
        (RANK[a.outcome.state] ?? 4) - (RANK[b.outcome.state] ?? 4),
    );
}

/** Marks the current state of these threads as seen. Their questions stay open on the thread. */
export function acknowledge(
  record: ReturnRecord,
  entries: readonly Pick<CatchUpEntry, "id" | "signature">[],
): ReturnRecord {
  const acked = { ...record.acked };
  for (const entry of entries) {
    delete acked[entry.id];
    acked[entry.id] = entry.signature;
  }
  const keys = Object.keys(acked);
  for (const key of keys.slice(0, Math.max(0, keys.length - 300))) delete acked[key];
  const done = new Set(entries.map((entry) => entry.id));
  return { ...record, acked, shown: (record.shown ?? []).filter((id) => !done.has(id)) };
}

/** Everything newsworthy now, as already seen: the baseline for a host's first visit. */
export function baseline(news: readonly CatchUpEntry[], now = Date.now()): ReturnRecord {
  return { ...acknowledge({ acked: {} }, catchUpEntries(news, { acked: {} })), seenAt: now };
}

/** Adds unseen news to the open catch-up. */
export function collect(record: ReturnRecord, news: readonly CatchUpEntry[]): ReturnRecord {
  const fresh = catchUpEntries(news, record).map((entry) => entry.id);
  return fresh.length
    ? { ...record, shown: [...new Set([...(record.shown ?? []), ...fresh])] }
    : record;
}

/**
 * Opening the catch-up in any Tot document. After an absence or restart of at least AWAY_MS,
 * unseen news joins it; a remount within that time, such as the composer moving into the
 * floating overlay, keeps it exactly as it was.
 */
export function resume(
  stored: ReturnRecord | null,
  news: readonly CatchUpEntry[],
  now = Date.now(),
): ReturnRecord {
  if (!stored) return baseline(news, now);
  return now - (stored.seenAt ?? 0) < AWAY_MS ? stored : collect(stored, news);
}

/** While the user is here, news is seen as it happens; only the open catch-up stays unread. */
export function observe(
  record: ReturnRecord,
  news: readonly CatchUpEntry[],
  now = Date.now(),
): ReturnRecord {
  const shown = new Set(record.shown ?? []);
  const seen = catchUpEntries(news, record).filter((entry) => !shown.has(entry.id));
  return { ...(seen.length ? acknowledge(record, seen) : record), seenAt: now };
}

export const returnKey = (instanceId: string, conversation: string) =>
  `tot-return:${instanceId}:${conversation}`;

export function readReturnRecord(storage: Pick<Storage, "getItem">, key: string) {
  try {
    const value = JSON.parse(storage.getItem(key) ?? "null") as {
      acked?: unknown;
      shown?: unknown;
      seenAt?: unknown;
    } | null;
    const acked = value?.acked;
    if (!acked || typeof acked !== "object" || Array.isArray(acked)) return null;
    return {
      acked: Object.fromEntries(
        Object.entries(acked).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
      shown: Array.isArray(value.shown)
        ? value.shown.filter((id): id is string => typeof id === "string")
        : [],
      ...(typeof value.seenAt === "number" && Number.isFinite(value.seenAt)
        ? { seenAt: value.seenAt }
        : {}),
    } satisfies ReturnRecord;
  } catch {
    return null;
  }
}

export function writeReturnRecord(
  storage: Pick<Storage, "setItem">,
  key: string,
  record: ReturnRecord,
) {
  try {
    storage.setItem(key, JSON.stringify(record));
  } catch {}
}

/** An absence shorter than this is a glance away; the conversation already shows what happened. */
export const AWAY_MS = 60_000;
