// What a finished task hands back, and what changed while the user was away. Everything here is
// derived from the service's durable task summary and open pending inputs; nothing is inferred.
import type { PendingInput, WorkSummaryItem, WorkSummaryState } from "./api.ts";
import { taskWorking, taskRemaining } from "./task-presentation.ts";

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

export type RegisteredPreview = {
  id: string;
  displayWorkId: string;
  workId?: string;
  title: string;
};

/** A registered preview belongs to the task whose work produced or displayed it. */
export function taskPreviews(item: WorkSummaryItem, previews: readonly RegisteredPreview[]) {
  const works = new Set(item.workIds);
  return previews.filter(
    (preview) => (preview.workId && works.has(preview.workId)) || works.has(preview.displayWorkId),
  );
}

const OUTPUT_STATES = new Set<WorkSummaryState>([
  "ready-to-test",
  "done",
  "shipped",
  "partial",
  "needs-input",
]);

function taskOutput(
  item: WorkSummaryItem,
  previews: readonly RegisteredPreview[],
): OutcomeOutput | null {
  const preview = taskPreviews(item, previews).at(-1);
  if (preview) return { kind: "preview", id: preview.id, title: preview.title };
  // A worker's checkout is only offered as output when the task produced reviewable code.
  const coded =
    item.pullRequests.length > 0 || item.shipments.length > 0 || item.state === "ready-to-test";
  const worker = item.threads.findLast((thread) => thread.projectId);
  return coded && worker?.projectId && OUTPUT_STATES.has(item.state)
    ? {
        kind: "changes",
        projectId: worker.projectId,
        threadId: worker.threadId,
        title: worker.title,
      }
    : null;
}

const QUIET = new Set<WorkSummaryState>(["working", "checking", "queued", "held", "budget-wait"]);
const SETTLED = new Set<WorkSummaryState>(["ready-to-test", "done", "shipped"]);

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

function taskQuestions(item: WorkSummaryItem, pending: readonly PendingInput[]) {
  const threads = new Set(item.threads.map((thread) => thread.threadId));
  return pending.filter((input) => threads.has(input.threadId));
}

function prDetail(pr: WorkSummaryItem["pullRequests"][number]) {
  const state = pr.isDraft
    ? "Draft"
    : pr.state
      ? pr.state[0]!.toUpperCase() + pr.state.slice(1).toLowerCase()
      : "Open";
  const checks = pr.checks?.total
    ? pr.checks.failed
      ? `${pr.checks.failed} failing`
      : pr.checks.pending
        ? "checks running"
        : "checks passed"
    : null;
  return [state, checks].filter(Boolean).join(" · ");
}

/**
 * The finished result of one task, or null while it is still in motion. A shipment is only named
 * from the service's verified receipts; review-ready work is never described as shipped.
 */
export function taskOutcome(
  item: WorkSummaryItem,
  pending: readonly PendingInput[] = [],
  previews: readonly RegisteredPreview[] = [],
): TaskOutcome | null {
  if (taskWorking(item) || QUIET.has(item.state)) return null;
  const questions = taskQuestions(item, pending);
  const review = item.state === "ready-to-test" ? (item.review?.needs ?? item.reason) : null;
  const waiting = [
    ...questions.map((input) => input.questions[0]?.question || input.title),
    ...(review ? [review] : []),
    ...(review && item.review?.recommendation
      ? [`Tot recommends: ${item.review.recommendation}`]
      : []),
    ...taskRemaining(item)
      .filter((entry) => entry.gate === "check")
      .map((entry) => entry.title),
  ].filter((text, index, all) => text && all.indexOf(text) === index);
  // A verified shipment is already in the service's label and links; otherwise say plainly that
  // reviewable or merged work has not shipped.
  const shipment =
    item.statusOverride || item.state === "shipped" || item.shipments.length
      ? null
      : item.state === "ready-to-test" || item.pullRequests.length
        ? "Not shipped"
        : null;
  return {
    taskId: item.id,
    title: item.title,
    project: item.project,
    state: item.state,
    status: item.statusOverride
      ? item.label
      : item.state === "ready-to-test"
        ? "Ready for review"
        : item.label,
    shipment,
    changed: plainSummary(
      item.statusOverride
        ? item.statusOverride.reason
        : ["failed", "blocked"].includes(item.state)
          ? (item.reason ?? item.result)
          : (item.activity ?? item.result),
    ),
    waiting,
    remaining: taskRemaining(item)
      .filter((entry) => entry.gate !== "check")
      .map((entry) => entry.title),
    links: [
      ...item.pullRequests.slice(0, 3).map((pr): OutcomeLink => ({
        kind: "pull-request",
        url: pr.url,
        label: `#${pr.number}`,
        detail: prDetail(pr),
        title: pr.title || `${pr.repository} #${pr.number}`,
      })),
      ...item.shipments.flatMap((release): OutcomeLink[] =>
        release.commitUrl
          ? [
              {
                kind: "shipment",
                url: release.commitUrl,
                label: release.version ? `v${release.version.replace(/^v/, "")}` : "Release",
              },
            ]
          : [],
      ),
    ],
    needsYou:
      item.state === "needs-input" ||
      questions.length > 0 ||
      (item.state === "ready-to-test" && item.review?.kind === "decision") ||
      taskRemaining(item).some((entry) => entry.gate === "check"),
    output: taskOutput(item, previews),
  };
}

/** Inline in the conversation only once there is something to inspect. */
export const inlineOutcome = (outcome: TaskOutcome | null) =>
  Boolean(
    outcome &&
    (outcome.state !== "needs-input" || outcome.changed || outcome.links.length) &&
    (outcome.changed || outcome.links.length || outcome.waiting.length || outcome.shipment),
  );

// ---- Returning ----------------------------------------------------------------------------------

/** What makes a task newsworthy. A change of signature is news; anything else is bookkeeping. */
export function catchUpSignature(item: WorkSummaryItem, pending: readonly PendingInput[] = []) {
  const outcome = taskOutcome(item, pending);
  if (!outcome || item.state === "partial" || item.state === "held") return null;
  const questions = taskQuestions(item, pending)
    .map((input) => input.key)
    .sort()
    .join(",");
  return [item.state, item.finishedAt ?? "", questions, outcome.waiting.join("\u0000")].join("|");
}

export type CatchUpEntry = { taskId: string; signature: string; outcome: TaskOutcome };
/**
 * Persisted per host and conversation and shared by every Tot document on this device: what has
 * been seen, the catch-up still open, and when the user was last here.
 */
export type ReturnRecord = { acked: Record<string, string>; shown?: string[]; seenAt?: number };

const RANK: Partial<Record<WorkSummaryState, number>> = {
  "needs-input": 0,
  "ready-to-test": 1,
  failed: 2,
  blocked: 2,
  done: 3,
  shipped: 3,
};

/** Unacknowledged news, decisions first. Each task appears once, with its current state. */
export function catchUpEntries(
  items: readonly WorkSummaryItem[],
  pending: readonly PendingInput[],
  record: ReturnRecord,
  only?: ReadonlySet<string>,
): CatchUpEntry[] {
  return items
    .flatMap((item) => {
      if (only && !only.has(item.id)) return [];
      const signature = catchUpSignature(item, pending);
      const outcome = signature && taskOutcome(item, pending);
      return signature && outcome && record.acked[item.id] !== signature
        ? [{ taskId: item.id, signature, outcome }]
        : [];
    })
    .sort(
      (a, b) =>
        Number(b.outcome.needsYou) - Number(a.outcome.needsYou) ||
        (RANK[a.outcome.state] ?? 4) - (RANK[b.outcome.state] ?? 4),
    );
}

/** Marks the current state of these tasks as seen. Their decisions stay open on the task itself. */
export function acknowledge(
  record: ReturnRecord,
  entries: readonly Pick<CatchUpEntry, "taskId" | "signature">[],
): ReturnRecord {
  const acked = { ...record.acked };
  for (const entry of entries) {
    delete acked[entry.taskId];
    acked[entry.taskId] = entry.signature;
  }
  const keys = Object.keys(acked);
  for (const key of keys.slice(0, Math.max(0, keys.length - 300))) delete acked[key];
  const done = new Set(entries.map((entry) => entry.taskId));
  return { ...record, acked, shown: (record.shown ?? []).filter((id) => !done.has(id)) };
}

/** Everything newsworthy now, as already seen: the baseline for a host's first visit. */
export function baseline(
  items: readonly WorkSummaryItem[],
  pending: readonly PendingInput[],
  now = Date.now(),
): ReturnRecord {
  return {
    ...acknowledge({ acked: {} }, catchUpEntries(items, pending, { acked: {} })),
    seenAt: now,
  };
}

/** Adds unseen news to the open catch-up. */
export function collect(
  record: ReturnRecord,
  items: readonly WorkSummaryItem[],
  pending: readonly PendingInput[],
): ReturnRecord {
  const news = catchUpEntries(items, pending, record).map((entry) => entry.taskId);
  return news.length
    ? { ...record, shown: [...new Set([...(record.shown ?? []), ...news])] }
    : record;
}

/**
 * Opening the catch-up in any Tot document. After an absence or restart of at least AWAY_MS,
 * unseen news joins it; a remount within that time, such as the composer moving into the
 * floating overlay, keeps it exactly as it was.
 */
export function resume(
  stored: ReturnRecord | null,
  items: readonly WorkSummaryItem[],
  pending: readonly PendingInput[],
  now = Date.now(),
): ReturnRecord {
  if (!stored) return baseline(items, pending, now);
  return now - (stored.seenAt ?? 0) < AWAY_MS ? stored : collect(stored, items, pending);
}

/** While the user is here, news is seen as it happens; only the open catch-up stays unread. */
export function observe(
  record: ReturnRecord,
  items: readonly WorkSummaryItem[],
  pending: readonly PendingInput[],
  now = Date.now(),
): ReturnRecord {
  const shown = new Set(record.shown ?? []);
  const seen = catchUpEntries(items, pending, record).filter((entry) => !shown.has(entry.taskId));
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

/** Signatures of outcomes that just settled, for the companion's one-time exhale. */
export function settledSignatures(items: readonly WorkSummaryItem[]) {
  return items
    .filter((item) => SETTLED.has(item.state) && !taskWorking(item))
    .map((item) => `${item.id}|${item.state}|${item.finishedAt ?? ""}`);
}
