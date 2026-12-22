import { requestOwners } from "./acting-for.ts";
import { ownerRequestId, requestProgress } from "./request-owner.ts";
import type { TaskIssue } from "./task-issues.ts";
import { controlMembers } from "./chat/control-scope.ts";
import { generationCache } from "./generation-cache.ts";
import { conciseTaskTitle, incompleteTaskTitle } from "./shared/task-title.ts";
import { userTaskAcceptance, userTaskDismissal } from "./task-acceptance.ts";
import { applyTaskStatus } from "./task-status.ts";
import { taskChangeActivity } from "./task-change.ts";
import { taskActivity, taskControlActivity, directTaskDone } from "./task-activity.ts";
import { focusedTracks, taskWakes } from "./autonomous-coordination.ts";
import { taskTitle } from "./goal-progress.ts";
import { brief, humanText, plain, withoutProject } from "./work-labels.ts";
import {
  lifecycleSnapshot,
  taskOutcome,
  taskLifecycle,
  taskCleanups,
  taskResumeAuthorization,
  taskReview,
  verifiedShipments,
} from "./task-lifecycle.ts";
import { taskTarget } from "./task-target.ts";
import type { ReadStore } from "./store.ts";
import type { WorkerWake } from "./shared/worker-events.ts";
import type { WorkRow } from "./shared/records.ts";
import type { WorkerRecord, DiscoveryRecord, GoalRecord, Settings } from "./shared/settings.ts";
import type {
  OrderedItem,
  WorkerReport,
  LifecycleReceipt,
  ReleaseCoverage,
} from "./shared/task-records.ts";
import type { DurableWake } from "./autonomous-coordination.ts";
import type {
  WorkSummaryItem,
  WorkSummaryState,
  PendingInput,
  PullRequest,
} from "../native-viewers/src/lib/api.ts";
import { isRecord } from "./shared/json.ts";
import { workerReasoning } from "./shared/reasoning-effort.ts";
import { researchTasks } from "./chat/research-tasks.ts";
type AcceptedSelection = { instanceId: string; model?: string | null; options?: unknown };
type TaskRow = WorkRow & { workers: WorkerRecord[]; outcome: ReturnType<typeof taskOutcome> };
type ReportSummary = { status: string; phase: string; at: string; summary: string | null };
type SummaryCard = Omit<Settings["pull-request-cards"][number], "source" | "checkedAt" | "host"> & {
  source: PullRequest["source"] | "release-coverage";
  checkedAt?: string;
  host?: string;
};
type SummaryItem = WorkSummaryItem & {
  nextWakeAt?: string | null;
  coordination?: {
    tracks: ReturnType<typeof focusedTracks>;
    integrationOwnerWorkId: string | null;
    allTracksTerminal: boolean;
  };
  projects?: { id: string; title: string }[];
  lifecycle?: ReturnType<typeof taskLifecycle>;
  resume?: ReturnType<typeof taskResumeAuthorization>;
  contributions?: (Partial<LifecycleReceipt> & { workId: string })[];
  review?: ReturnType<typeof taskReview>;
  targetVersion?: string | null;
  versionState?: string;
  shippedVersion?: string | null;
  releaseCoverage?: ReleaseCoverage[];
  contributionVersions?: {
    threadId: string;
    runId?: string | null;
    projectId?: string;
    targetVersion: string | null;
    releases: { version: string; releaseId: string; commit: string }[];
  }[];
};

// One line per user-requested task, derived from the durable records that already own it: goal
// grouping (a follow-up joins its goal), accepted workers on every revision, assessed outcomes,
// delivered reports, ordered follow-through, pending questions, stops, T3-registered pull requests
// and shipment receipts. It stores nothing of its own.

const ACTIVE_WORKER = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const ORDER = [
  "working",
  "checking",
  "needs-input",
  "budget-wait",
  "queued",
  "blocked",
  "failed",
  "partial",
  "ready-to-test",
  "held",
  "done",
  "shipped",
];
export const FINISHED = new Set(["done", "shipped"]);
const RECENT_FINISHED = 5;
const RECENT_MS = 12 * 60 * 60 * 1000;
const ATTENTION_MS = 24 * 60 * 60 * 1000;
// Retention: live work, questions and holds always show. Blocked, failed and partly done work shows
// for a day after its last update, test-ready work for 12 hours, and either stays while its ordered
// scope is unfinished. Finished work leaves the list for a short history of the 5 latest from the
// last 12 hours. Nothing here settles, closes or deletes a record.
const ALWAYS = new Set(["needs-input", "working", "queued", "held", "budget-wait"]);
const ATTENTION = new Set(["blocked", "failed", "partial"]);
const LIVE_OR_SHIPPED = new Set([...ALWAYS, "shipped"]);
const VERSION_PREFIX = /^\s*v?\d+\.\d+\.\d+(?:-[\w.]+)?\s*[:·-]\s*/i;
const presentedTitle = (title: string, project: string) =>
  withoutProject(plain(title).replace(/\s*\[tot:[^\]]*\]/g, ""), project).replace(
    VERSION_PREFIX,
    "",
  );
/** The title Tot shows when nothing better than the request itself names the task. */
export const requestTitle = (request: string, project: string) =>
  presentedTitle(taskTitle(null, [], request), project);
/**
 * A title a generated name may replace: one that only repeats the request, or a label clipped
 * mid-sentence ("…with a…"), as when a worker launched without a title of its own.
 */
export const nameableTitle = (title: string, request: string, project: string) =>
  title === requestTitle(request, project) || /…\s*$/.test(title) || incompleteTaskTitle(title);

/** Each thread's model selection exactly as T3 accepted its launch. A later send to the same thread keeps it. */
export function acceptedSelections(store: Pick<ReadStore, "db">) {
  const rows = store.db
    .prepare(
      "SELECT json_extract(value,'$.accepted.threadId') AS threadId, json_extract(value,'$.accepted.modelSelection') AS selection FROM settings WHERE (key GLOB 'native-mcp:*' OR key GLOB 'project-route:*') AND json_extract(value,'$.accepted.modelSelection.instanceId') IS NOT NULL",
    )
    .all();
  const selections = new Map<string, AcceptedSelection>();
  for (const row of rows) {
    const value: unknown = JSON.parse(String(row.selection));
    if (typeof row.threadId === "string" && isRecord(value) && typeof value.instanceId === "string")
      selections.set(row.threadId, {
        instanceId: value.instanceId,
        model: typeof value.model === "string" ? value.model : null,
        options: value.options,
      });
  }
  return selections;
}

/** The provider T3 accepted the thread with, named from the advertised catalog. Never guessed. */
export function workerIdentity(
  worker: Pick<WorkerRecord, "threadId" | "modelSelection">,
  selections: ReadonlyMap<string, AcceptedSelection>,
  providers: DiscoveryRecord["providers"] = [],
) {
  const selection = worker.modelSelection ?? selections.get(worker.threadId);
  if (!selection?.instanceId)
    return { provider: null, model: null, driverKind: null, reasoning: undefined };
  const advertised = providers.find(
    (provider) => provider.providerInstanceId === selection.instanceId,
  );
  const advertisedModel = advertised?.models?.find((model) => model.id === selection.model);
  // Older worker records dropped options; the accepted receipt still holds what T3 accepted.
  const reasoning = workerReasoning(
    selection.options ?? selections.get(worker.threadId)?.options,
    advertisedModel,
  );
  return {
    reasoning,
    driverKind: advertised?.driverKind ?? null,
    provider: {
      instanceId: selection.instanceId,
      driverKind: advertised?.driverKind ?? null,
      name: advertised?.displayName ?? advertised?.driverKind ?? "Configured provider",
    },
    model: selection.model ? (advertisedModel?.label ?? selection.model) : null,
  };
}

/** The readable part of a delivered report: its first summary paragraph, without headers, quotes or links. */
function reportSummary(text: unknown) {
  const lines = String(text ?? "")
    .split("\n")
    .slice(1);
  const paragraph = lines
    .join("\n")
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .split("\n")
        .filter((line) => !/^\s*(?:>|- |\[)/.test(line))
        .join(" "),
    )
    .find((block) => humanText(block));
  return paragraph ? brief(humanText(paragraph), 180) : null;
}

function taskState({
  live,
  questions,
  stopped,
  holds,
  rows,
  shipment,
  report,
  answered = false,
  ordered,
  parts,
  lifecycle,
  cleanup,
  review,
  budgetWait,
}: {
  /** Tot already answered a finished worker run in chat without recording its outcome. */
  answered?: boolean;
  live: string[];
  questions: boolean;
  stopped: boolean;
  holds: OrderedItem[];
  rows: TaskRow[];
  shipment?: ReturnType<typeof verifiedShipments>[number];
  report?: ReportSummary;
  ordered: OrderedItem[];
  parts: NonNullable<GoalRecord["parts"]>;
  lifecycle: ReturnType<typeof taskLifecycle> | undefined;
  cleanup: ReturnType<typeof taskCleanups>[number] | undefined;
  review: ReturnType<typeof taskReview>;
  budgetWait: ReturnType<typeof taskResumeAuthorization> | DurableWake;
}): { state: WorkSummaryState; label: string } {
  if (questions) return { state: "needs-input", label: "Needs your input" };
  if (stopped || ordered.some((entry: { gate: string }) => entry.gate === "stopped"))
    return { state: "held", label: "Stopped" };
  // An explicit later hold outranks any earlier result: the remaining scope is waiting on the user.
  if (holds.length) return { state: "held", label: "On hold" };
  if (live.some((status: string) => ["starting", "running", "waiting"].includes(status)))
    return { state: "working", label: "Working" };
  if (live.length) return { state: "queued", label: "Starting" };
  if (budgetWait) return { state: "budget-wait", label: "Waiting for budget reset" };
  // Verified delivery stays delivered while its independent closeout is pending.
  if (shipment && !shipment.partial && parts.every((part) => part.state === "done"))
    return {
      state: "shipped",
      label: shipment.version ? `Shipped in ${shipment.version}` : "Shipped",
    };
  if (cleanup)
    return {
      state: "blocked",
      label: shipment ? `Blocked after ${shipment.version ?? "shipping"}` : "Closeout pending",
    };
  if (review) return { state: "ready-to-test", label: "Ready to test" };
  if (lifecycle?.status === "done") return { state: "done", label: "Done" };
  if (lifecycle?.status === "shipped")
    return {
      state: "shipped",
      label: shipment?.version ? `Shipped in ${shipment.version}` : "Shipped",
    };
  const owners = rows.filter((row) => row.workers.length);
  const latest = owners
    .map((row) => row.outcome)
    .filter((value): value is NonNullable<typeof value> => value != null)
    .sort((a, b) => String(b.assessedAt ?? "").localeCompare(String(a.assessedAt ?? "")))[0];
  if (latest?.status === "blocked")
    return {
      state: "blocked",
      label: shipment ? `Blocked after ${shipment.version ?? "shipping"}` : "Blocked",
    };
  if (latest?.status === "failed") return { state: "failed", label: "Failed" };
  const unassessed = owners.filter((row) => row.outcome?.status !== "completed");
  // A run that was stopped produces no result to assess, so it must not wait in "Checking result".
  if (
    unassessed.length &&
    unassessed.every((row) =>
      row.workers.every((worker) => ["cancelled", "interrupted"].includes(worker.status)),
    )
  )
    return { state: "held", label: "Stopped" };
  // The task list mirrors activity: a completed run whose result is showing in chat is done. It
  // needs no separate sign-off; a correction starts new work. Only a run that did not complete
  // still waits on someone.
  if (
    unassessed.length &&
    !(
      answered &&
      unassessed.every((row) => row.workers.every((worker) => worker.status === "completed"))
    )
  )
    return answered
      ? { state: "ready-to-test", label: "Waiting for review" }
      : { state: "checking", label: "Checking result" };
  if (parts.some((part: { state: string }) => part.state !== "done"))
    return { state: "partial", label: "Partly done" };
  // A worker finishing, a PR merging, the user's test and a verified shipment are separate events.
  if (shipment)
    return shipment.partial
      ? { state: "partial", label: "Partly shipped" }
      : {
          state: "shipped",
          label: shipment.version ? `Shipped in ${shipment.version}` : "Shipped",
        };
  if (
    report?.phase === "delivered" &&
    report.status === "completed" &&
    !ordered.some((entry: { completion: string }) => entry.completion === "shipment")
  )
    return { state: "done", label: "Done" };
  return { state: "done", label: "Done" };
}

const summaries =
  generationCache<Map<string, { at: number; value: ReturnType<typeof buildWorkSummary> }>>();
// Summaries change with the store; time only moves 12-hour windows and age labels.
const SUMMARY_REUSE_MS = 5000;

/** The Tasks summary, rebuilt once per store change instead of once per reader. */
export function workSummary(
  source: ReadStore,
  pendingInputs: PendingInput[] = [],
  now = Date.now(),
  includeHistory = false,
  includeResultSummaries = false,
) {
  const key = JSON.stringify([pendingInputs, includeHistory, includeResultSummaries]);
  const built = summaries(source, () => new Map());
  const hit = built.get(key);
  if (hit && Math.abs(now - hit.at) < SUMMARY_REUSE_MS) return hit.value;
  // Pin one read snapshot across the many lookups instead of reacquiring a
  // SQLite read lock per setting. Never close a caller-owned transaction.
  const ownRead = !source.db.isTransaction;
  if (ownRead) source.db.exec("BEGIN");
  let value;
  try {
    value = buildWorkSummary(source, pendingInputs, now, includeHistory, includeResultSummaries);
  } finally {
    if (ownRead) source.db.exec("END");
  }
  if (built.size >= 8) built.clear();
  built.set(key, { at: now, value });
  return value;
}

function buildWorkSummary(
  source: ReadStore,
  pendingInputs: PendingInput[] = [],
  now = Date.now(),
  includeHistory = false,
  includeResultSummaries = false,
) {
  const store = lifecycleSnapshot(source);
  const { children: researchByWork, retained: retainedByWork } = researchTasks(store);
  const discovery = store.get("discovery"),
    providers = discovery?.providers ?? [];
  const projects = new Map((discovery?.projects ?? []).map((project) => [project.id, project]));
  const ordered = store.get("ordered-work")?.items ?? [];
  const cards: SummaryCard[] = [...store.get("pull-request-cards", [])];
  const selections = acceptedSelections(store);
  for (const coverage of store.get("release-coverages", []))
    for (const pr of coverage.pullRequests ?? []) {
      if (!cards.some((card) => card.url === pr.url))
        cards.push({
          ...pr,
          id: `github.com/${pr.repository.toLowerCase()}#${pr.number}`,
          workId: coverage.workId,
          linkedThreadId: coverage.threadId,
          linkedEnvironmentId: coverage.environmentId,
          state: "merged",
          source: "release-coverage",
        });
    }
  const stalledWakes = store.db
    .prepare(
      "SELECT value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND phase IN ('retry-blocked','uncertain')",
    )
    .all()
    .map((row) => JSON.parse(String(row.value)) as WorkerWake);
  const reports = new Map<string, ReportSummary>();
  // Finished runs Tot answered in chat, or whose result card is already showing. "Checking" is only
  // for a result nobody can see yet; Tot's own assessment is extra.
  const answeredWork = new Set(
    store.db
      .prepare(
        "SELECT json_extract(value,'$.event.workId') AS workId FROM settings WHERE key GLOB 'worker-report:*' AND (json_extract(value,'$.acknowledgement.kind')='answered-result' OR (json_extract(value,'$.fact.phase')='visible' AND json_extract(value,'$.event.update.kind')='completed'))",
      )
      .all()
      .map((row) => String(row.workId)),
  );
  const resultSummaries = new Map<string, { messageId: string; summary: string }[]>();
  // Coordinator chat runs that spoke about a work: its own accepted run, delivered reports and
  // control inputs aimed at it. A reply in any of them belongs to that task.
  const speakingRuns = new Map<string, Set<string>>();
  const speaks = (workId: unknown, runId: unknown) => {
    if (typeof workId !== "string" || typeof runId !== "string" || !runId) return;
    const runs = speakingRuns.get(workId) ?? new Set<string>();
    speakingRuns.set(workId, runs.add(runId));
  };
  for (const row of store.db
    .prepare(
      "SELECT json_extract(value,'$.assignmentWorkId') AS workId, json_extract(value,'$.runId') AS runId FROM settings WHERE key GLOB 'work-source:*' AND json_extract(value,'$.assignmentWorkId') IS NOT NULL",
    )
    .all())
    speaks(row.workId, row.runId);
  // A result turn speaks for every task whose result it was told, not only the first.
  for (const row of store.db
    .prepare(
      "SELECT control.value AS proof, work.run_id AS runId FROM settings control JOIN work ON control.key = 'worker-control:' || work.id WHERE control.key GLOB 'worker-control:*'",
    )
    .all())
    for (const member of controlMembers(JSON.parse(String(row.proof))))
      speaks(member.workId, row.runId);
  for (const row of store.db
    .prepare(
      "SELECT value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.status') IS NOT NULL",
    )
    .all()) {
    const report = JSON.parse(String(row.value)) as WorkerReport & { status: string },
      at = report.deliveredAt ?? report.preparedAt ?? "";
    if (!report.event?.workId || report.phase === "dismissed") continue;
    if (
      includeResultSummaries &&
      report.phase === "delivered" &&
      report.summary &&
      report.fact?.messageId &&
      ["completed", "local-review"].includes(report.status)
    ) {
      const items = resultSummaries.get(report.event.workId) ?? [];
      items.push({ messageId: report.fact.messageId, summary: report.summary });
      resultSummaries.set(report.event.workId, items);
    }
    speaks(report.event.workId, report.source?.runId);
    if ((reports.get(report.event.workId)?.at ?? "") <= at)
      reports.set(report.event.workId, {
        status: report.status,
        phase: report.phase,
        at,
        summary: reportSummary(report.text),
      });
  }
  type Group = { id: string; rows: TaskRow[] };
  const groups = new Map<string, Group>();
  const groupByWork = new Map<string, string>();
  const factMessages = new Map<string, { id: string; at: string }[]>();
  for (const row of store.db
    .prepare(
      "SELECT json_extract(value,'$.event.workId') AS workId,json_extract(value,'$.fact.messageId') AS messageId,json_extract(value,'$.fact.visibleAt') AS at FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.fact.phase')='visible' ORDER BY json_extract(value,'$.fact.visibleAt') DESC LIMIT 256",
    )
    .all()) {
    if (
      typeof row.workId !== "string" ||
      typeof row.messageId !== "string" ||
      !/^tot-fact:[a-f0-9]{40}$/.test(row.messageId)
    )
      continue;
    const messages = factMessages.get(row.workId) ?? [];
    if (messages.length < 8 && !messages.some((message) => message.id === row.messageId))
      messages.push({ id: row.messageId, at: String(row.at ?? "") });
    factMessages.set(row.workId, messages);
  }
  for (const row of store.all("work", "1=1 ORDER BY created_at ASC")) {
    if (store.get(`work-kind:${row.id}`) === "provider-control") continue;
    // Steering and follow-ups join the goal they were routed to, so one request stays one task.
    const id = ownerRequestId(store, row.id);
    const group = groups.get(id) ?? { id, rows: [] };
    group.rows.push({
      ...row,
      workers: store.get(`workers:${row.id}`, []),
      outcome: taskOutcome(store, row),
    });
    groups.set(id, group);
    groupByWork.set(row.id, id);
  }
  const queue = new Map(store.get("queue", []).map((entry) => [entry.workId, entry]));
  // Older backends recorded the assessed outcome on the queue entry instead.
  for (const group of groups.values())
    for (const row of group.rows) {
      const legacy = queue.get(row.id);
      row.outcome ??=
        legacy?.completion === "assessed_outcome"
          ? {
              status: legacy.status,
              assessedAt: legacy.completedAt ?? legacy.updatedAt ?? row.updated_at,
            }
          : null;
    }
  const wakesByTask = Map.groupBy(
    taskWakes(store, [...groups.values()].flatMap((group) => group.rows.map((row) => row.id))),
    (wake) => ownerRequestId(store, wake.workId),
  );
  const items: SummaryItem[] = [];
  const lifecycles = new Map([...groups.keys()].map((id) => [id, taskLifecycle(store, id)]));
  // Walk transfers in group order. A contributing task can name multiple rows of one owner.
  const contributionsByOwner = new Map<string, Group[]>();
  for (const other of groups.values()) {
    const owners = new Set<string>();
    for (const transfer of lifecycles.get(other.id)?.transfers ?? []) {
      const owner = groupByWork.get(transfer.workId);
      if (owner && !owners.has(owner)) {
        owners.add(owner);
        const contributions = contributionsByOwner.get(owner) ?? [];
        contributions.push(other);
        contributionsByOwner.set(owner, contributions);
      }
    }
  }
  for (const group of groups.values()) {
    const lifecycle = lifecycles.get(group.id);
    if (lifecycle?.status === "superseded") continue;
    const owner = group.rows.find((row) => row.id === group.id) ?? group.rows[0];
    const goal = requestProgress(store, group.id);
    const workers = group.rows.flatMap((row) => row.workers);
    const research = group.rows.flatMap((row) => researchByWork.get(row.id) ?? []);
    const retained = group.rows.flatMap((row) => retainedByWork.get(row.id) ?? []);
    if (
      !workers.length &&
      !research.length &&
      !retained.length &&
      !store.get(`task-identity:${group.id}`) &&
      !((goal?.version ?? 0) > 0)
    )
      continue;
    const workIds = new Set(group.rows.map((row) => row.id));
    const chatRuns = new Set<string>();
    for (const row of group.rows) {
      for (const runId of [row.run_id, store.get(`work-source:${row.id}`)?.runId])
        if (runId) chatRuns.add(runId);
      for (const runId of speakingRuns.get(row.id) ?? []) chatRuns.add(runId);
      for (const worker of row.workers)
        for (const runId of [worker.sourceRunId, worker.originRunId])
          if (runId) chatRuns.add(runId);
    }
    const chatMessages = group.rows
      .flatMap((row) => factMessages.get(row.id) ?? [])
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 16)
      .map((message) => message.id);
    const chatMessageIds = new Set(chatMessages);
    const narratives = group.rows
      .flatMap((row) => resultSummaries.get(row.id) ?? [])
      .filter((result) => chatMessageIds.has(result.messageId));
    const threads = [
      ...new Map(
        workers.map((worker) => [`${worker.environmentId}:${worker.threadId}`, worker]),
      ).values(),
    ];
    const threadIds = new Set([...threads, ...research].map((worker) => worker.threadId));
    const tracks = focusedTracks(
      store,
      group.rows.map((row) => row.id),
    );
    const bound = ordered.filter(
      (entry) => entry.workId && workIds.has(entry.workId) && entry.gate !== "cancelled",
    );
    const holds = bound.filter((entry: { gate: string }) => entry.gate === "deferred");
    const resume = taskResumeAuthorization(store, group.id);
    const wakes = wakesByTask.get(group.id) ?? [];
    const budgetWait =
      wakes.find(
        (wake) => wake.kind === "usage-reset" && ["waiting", "queued"].includes(wake.phase),
      ) ?? (resume && !holds.length ? resume : null);
    const wake =
      wakes[0] ??
      (resume && "at" in resume && !resume.probes && resume.phase === "waiting" && !holds.length
        ? resume
        : undefined);
    const nextWake = wake
      ? {
          at: wake.at,
          timeZone: wake.timeZone,
          reason: wake.reason,
          status: wake.phase,
        }
      : null;
    const latestReport = group.rows
      .map((row) => reports.get(row.id))
      .filter((value): value is ReportSummary => value != null)
      .sort((a, b) => b.at.localeCompare(a.at))[0];
    const shipped = verifiedShipments(store, group.rows).sort((a, b) =>
      String(b.shippedAt ?? "").localeCompare(String(a.shippedAt ?? "")),
    );
    const contributions = contributionsByOwner.get(group.id) ?? [];
    const associatedWorkers = [
      ...workers,
      ...contributions.flatMap((other) => other.rows.flatMap((row) => row.workers)),
    ];
    const associatedThreads = [
      ...new Map(
        associatedWorkers.map((worker) => [`${worker.environmentId}:${worker.threadId}`, worker]),
      ).values(),
    ];
    const associatedIds = new Set([
      ...workIds,
      ...contributions.flatMap((other) => other.rows.map((row) => row.id)),
    ]);
    const projectId = workers[0]?.projectId ?? owner.project_id;
    const project = plain(projects.get(projectId)?.title ?? "");
    const cleanup = taskCleanups(store, group.id)[0];
    const review = taskReview(store, group.id);
    const currentRows = group.rows.filter((row) =>
      row.workers.some((worker) =>
        threads.some(
          (current) =>
            current.environmentId === worker.environmentId &&
            current.threadId === worker.threadId &&
            current.runId === worker.runId,
        ),
      ),
    );
    for (const row of currentRows)
      if (!row.outcome) {
        const shared = currentRows.find(
          (other) =>
            other.outcome &&
            row.workers.every((worker) =>
              other.workers.some(
                (current) =>
                  current.environmentId === worker.environmentId &&
                  current.threadId === worker.threadId &&
                  current.runId === worker.runId,
              ),
            ),
        );
        if (shared) row.outcome = shared.outcome;
      }
    let { state, label } = taskState({
      live: threads
        .filter((worker) => ACTIVE_WORKER.has(worker.status))
        .map((worker) => worker.status)
        .concat(
          research.filter((child) => ACTIVE_WORKER.has(child.status)).map((child) => child.status),
        ),
      questions: pendingInputs.some(
        (request) => request.status === "pending" && threadIds.has(request.threadId),
      ),
      stopped: group.rows.some((row) => store.get(`stop:${row.id}`)),
      holds,
      rows: currentRows,
      ordered: bound,
      shipment: shipped[0],
      report: latestReport,
      answered: group.rows.some((row) => answeredWork.has(row.id)),
      parts: goal?.parts ?? [],
      lifecycle,
      cleanup,
      review,
      budgetWait,
    });
    const blockedPart = (goal?.parts ?? []).find(
      (part: { state: string }) => part.state === "blocked",
    );
    // Without workers, taskState defaults to done. Only a verified terminal outcome
    // takes precedence over the retained request's own status.
    const confirmedFinished =
      state === "shipped" || (state === "done" && lifecycle?.status === "done");
    if (
      !workers.length &&
      !research.length &&
      !confirmedFinished &&
      !["held", "needs-input"].includes(state)
    ) {
      state =
        retained.length && retained.every((row) => row.status === "addressed")
          ? "done"
          : retained.length && retained.every((row) => row.status === "cancelled")
            ? "held"
            : retained.some((row) => row.status === "blocked")
              ? "blocked"
              : "partial";
      label = { done: "Done", held: "Stopped", blocked: "Blocked", partial: "Needs follow-up" }[
        state
      ];
    }
    if (!workers.length && research.length && !["held", "needs-input"].includes(state)) {
      if (research.some((child) => ACTIVE_WORKER.has(child.status))) {
        state = "working";
        label = "Researching";
      } else if (research.every((child) => child.request?.status === "addressed")) {
        state = "done";
        label = "Done";
      } else if (research.every((child) => child.request?.status === "cancelled")) {
        state = "held";
        label = "Stopped";
      } else if (
        research.some(
          (child) =>
            child.request?.status === "blocked" ||
            ["failed", "interrupted", "cancelled"].includes(child.status),
        )
      ) {
        state = "blocked";
        label = "Research needs attention";
      } else if (
        research.some(
          (child) => child.request?.retention === "explicit" && child.request.status === "pending",
        )
      ) {
        state = "partial";
        label = "Needs follow-up";
      } else {
        state = "checking";
        label = "Preparing result";
      }
    }
    const directActivity = taskActivity(store, group.id) ?? taskControlActivity(store, group.id);
    const pausedChange = holds.length ? taskChangeActivity(store, group.id) : null;
    if (pausedChange && state === "held") {
      state = "working";
      label = "Applying change";
    }
    if (directActivity && !["needs-input", "held"].includes(state) && !pausedChange) {
      state = "working";
      label = "Working";
    }
    const isWorking =
      state !== "held" &&
      (Boolean(directActivity || pausedChange) ||
        [...threads, ...research].some((worker) => ACTIVE_WORKER.has(worker.status)));
    const blocker = FINISHED.has(state)
      ? null
      : (cleanup?.reason ??
        blockedPart?.reason ??
        blockedPart?.blocker ??
        currentRows.find((row) => row.outcome?.status === "blocked")?.outcome?.evidence ??
        null);
    const stalledWake = stalledWakes.find(
      (wake) =>
        workIds.has(wake.workId) &&
        threads.some(
          (worker) =>
            worker.environmentId === wake.environmentId &&
            worker.threadId === wake.threadId &&
            worker.runId === wake.runId,
        ),
    );
    const wakeBlocker = FINISHED.has(state)
      ? null
      : ((stalledWake
          ? brief(humanText(stalledWake.error ?? ""), 140) ||
            "Result delivery needs reconciliation."
          : null) ?? wakes.find((wake) => wake.blockedReason)?.blockedReason);
    if (wakeBlocker && !isWorking && !FINISHED.has(state) && state !== "held") {
      state = "blocked";
      label = "Result saved; delivery needs attention";
    }
    const blocked = Boolean(
      blocker || wakeBlocker || state === "blocked" || state === "budget-wait",
    );
    const reason =
      wakeBlocker ??
      (state === "budget-wait"
        ? (budgetWait?.reason ?? "Provider budget reached. Waiting for its verified reset.")
        : blocked && isWorking
          ? blocker
          : state === "held"
            ? holds[0]
              ? brief(humanText(holds[0].title), 120)
              : null
            : review
              ? review.needs
              : ["blocked", "failed"].includes(state)
                ? (cleanup?.reason ??
                  retained.find((request) => request.status === "blocked" && request.reason)
                    ?.reason ??
                  research.find((child) => child.request?.status === "blocked")?.request?.reason ??
                  latestReport?.summary ??
                  (blocker ? brief(humanText(blocker), 240) : null) ??
                  (state === "failed"
                    ? "The run failed before reporting a reason."
                    : "No blocker details were recorded."))
                : (blocker ? brief(humanText(blocker), 240) : null));
    const next = pausedChange
      ? "Apply this change only; broader task stays paused"
      : state === "budget-wait"
        ? nextWake
          ? "Resume the same authorized owner at reset"
          : "Await the supported native reset control"
        : state === "held" && resume
          ? "Manual hold remains in place"
          : state === "held" && holds[0]
            ? "Waiting for you to resume it"
            : wakeBlocker
              ? "Reconcile the saved result with its original task; the worker job does not need to restart"
              : review
                ? review.needs
                : state === "blocked" && cleanup?.nextAction
                  ? brief(humanText(cleanup.nextAction), 140)
                  : blockedPart?.next
                    ? brief(humanText(blockedPart.next), 140)
                    : goal?.next?.[0] && !FINISHED.has(state)
                      ? brief(humanText(goal.next[0]), 140)
                      : state === "partial" && (retained.length || research.length)
                        ? brief(
                            humanText(
                              retained.find((request) => request.status === "pending")?.reason ??
                                research.find(
                                  (child) =>
                                    child.request?.retention === "explicit" &&
                                    child.request.status === "pending",
                                )?.request?.reason ??
                                "Continue the retained request",
                            ),
                            180,
                          )
                        : research.length && state === "checking"
                          ? "Report the research result in chat"
                          : null;
    const finishedAt = FINISHED.has(state)
      ? (lifecycle?.recordedAt ??
        shipped[0]?.shippedAt ??
        group.rows
          .map((row) => row.outcome?.assessedAt)
          .filter(Boolean)
          .sort()
          .at(-1) ??
        latestReport?.at ??
        (research.length || retained.length ? owner.updated_at : null))
      : null;
    const updatedAt = group.rows.reduce(
      (latest, row) => (row.updated_at > latest ? row.updated_at : latest),
      "",
    );
    const age = now - Date.parse(updatedAt),
      openScope =
        !FINISHED.has(state) &&
        (bound.some((entry: { gate: string }) => entry.gate !== "deferred") ||
          cleanup ||
          research.length > 0 ||
          retained.length > 0);
    if (
      !includeHistory &&
      !ALWAYS.has(state) &&
      !openScope &&
      !(age < (ATTENTION.has(state) ? ATTENTION_MS : RECENT_MS))
    )
      continue;
    const title = presentedTitle(
      store.get(`task-identity:${group.id}`)?.title ?? taskTitle(goal, [], owner.request),
      project,
    );
    // A title that only repeats the request or was clipped gives way to a generated name; a rename
    // wins over both.
    const named = store.get(`task-name:${group.id}`);
    items.push({
      id: group.id,
      title:
        store.get(`task-title:${group.id}`)?.title ??
        (named?.title &&
        named.request === owner.request &&
        nameableTitle(title, owner.request, project)
          ? named.title
          : title || brief(owner.request, 80)),
      project,
      projectId: projectId && projectId !== "__workspace__" ? projectId : null,
      state,
      label,
      reason,
      next,
      isWorking,
      blocked,
      nextWake,
      coordination: {
        tracks,
        integrationOwnerWorkId: tracks[0]?.integrationOwnerWorkId ?? null,
        allTracksTerminal:
          tracks.length > 0 &&
          tracks.every((track) => track.accepted && track.status === "completed"),
      },
      nextWakeAt: nextWake?.at ?? null,
      finishedAt,
      activity: latestReport?.summary ?? goal?.summary ?? null,
      result:
        group.rows
          .map((row) => row.outcome)
          .filter((value): value is NonNullable<typeof value> => value != null)
          .sort((a, b) => String(b.assessedAt ?? "").localeCompare(String(a.assessedAt ?? "")))[0]
          ?.evidence ??
        (includeResultSummaries
          ? research
              .map((child) => child.result)
              .filter(Boolean)
              .join("\n\n") || null
          : null),
      progress:
        FINISHED.has(state) || ["blocked", "failed", "held"].includes(state)
          ? null
          : (latestReport?.summary ?? (goal?.summary ? brief(humanText(goal.summary), 180) : null)),
      asked: brief(owner.request, 140),
      updatedAt,
      threadId: threads.at(-1)?.threadId ?? research.at(-1)?.threadId ?? null,
      workIds: [...workIds],
      chatRuns: [...chatRuns],
      ...(chatMessages.length ? { chatMessages } : {}),
      ...(narratives.length ? { resultSummaries: narratives } : {}),
      followUps: group.rows.filter((row) => row.id !== owner.id && row.request).length,
      projects: [...new Set(associatedWorkers.map((worker) => worker.projectId))].flatMap((id) => {
        const project = id ? projects.get(id) : null;
        return project ? [{ id: project.id, title: plain(project.title) }] : [];
      }),
      lifecycle,
      resume,
      contributions: contributions.map((other) => ({
        workId: other.id,
        ...lifecycles.get(other.id),
      })),
      review,
      targetVersion: taskTarget(store, group.id, projectId)?.version ?? null,
      versionState: taskTarget(store, group.id, projectId)?.version ?? "Unreleased",
      shippedVersion: shipped.find((release) => !release.partial)?.version ?? null,
      releaseCoverage: store
        .get("release-coverages", [])
        .filter((entry) => associatedIds.has(entry.workId)),
      contributionVersions: associatedWorkers.map((worker) => ({
        threadId: worker.threadId,
        runId: worker.runId,
        projectId: worker.projectId,
        targetVersion:
          worker.targetVersion ??
          taskTarget(store, worker.assignmentWorkId ?? group.id, worker.projectId)?.version ??
          null,
        releases: store
          .get("release-coverages", [])
          .filter(
            (entry) =>
              entry.environmentId === worker.environmentId &&
              entry.threadId === worker.threadId &&
              entry.runId === worker.runId,
          )
          .map((entry) => ({
            version: entry.version,
            releaseId: entry.releaseId,
            commit: entry.commit,
          })),
      })),
      threads: [
        ...associatedThreads.map((worker) => ({
          threadId: worker.threadId,
          environmentId: worker.environmentId,
          projectId: worker.projectId,
          title: plain(worker.title ?? taskTitle(goal, workers, owner.request))
            .replace(/\s*\[tot:[^\]]*\]/g, "")
            .replace(VERSION_PREFIX, ""),
          status: worker.status,
          link: `t3-thread://v1/${worker.threadId}`,
          ...workerIdentity(worker, selections, providers),
        })),
        ...research.map((child) => ({
          threadId: child.threadId,
          environmentId: child.environmentId,
          title: plain(taskTitle(goal, [], owner.request)),
          status: child.status,
          link: `t3-thread://v1/${child.threadId}`,
          provider: null,
          model: null,
        })),
      ],
      // Linked only by T3's own registration: the PR's owning request or its registered thread.
      pullRequests: cards
        .filter((card) =>
          card.associations?.length
            ? card.associations.some(link => associatedIds.has(link.workId))
            : associatedIds.has(card.workId) || associatedThreads.some(worker =>
                worker.threadId === card.linkedThreadId &&
                (!card.linkedEnvironmentId || card.linkedEnvironmentId === worker.environmentId)),
        )
        .map((card) => ({
          id: card.id,
          url: card.url,
          repository: card.repository,
          number: card.number,
          title: plain(card.title ?? ""),
          state: card.state ?? null,
          isDraft: Boolean(card.isDraft),
          headCommit: card.headCommit ?? null,
          mergeCommit: card.mergeCommit ?? null,
          checkedAt: card.checkedAt ?? null,
          checks: card.checks ?? null,
          review: card.review ?? null,
          mergeState: card.mergeState ?? null,
          live: card.source === "github_live",
          associations: card.associations ?? [],
          versions: store
            .get("release-coverages", [])
            .filter((entry) =>
              entry.pullRequests?.some(
                (pr) =>
                  pr.repository.toLowerCase() === card.repository.toLowerCase() &&
                  pr.number === card.number,
              ),
            )
            .map((entry) => ({ version: entry.version, releaseId: entry.releaseId })),
        })),
      shipments: shipped.map((release) => ({
        version: release.version ?? null,
        shippedAt: release.shippedAt ?? null,
        commitUrl: release.commitUrl ?? null,
      })),
      remaining: bound
        .filter((entry: { gate: string }) => entry.gate === "deferred" || entry.gate === "check")
        .map((entry) => ({ title: brief(humanText(entry.title), 100), gate: entry.gate })),
    });
  }
  for (const entry of ordered) {
    if (entry.workId || entry.gate === "cancelled") continue;
    const projectId = entry.projectIds?.[0] ?? null;
    const directActivity = taskActivity(store, `ordered:${entry.id}`);
    const completion = directTaskDone(store, `ordered:${entry.id}`)
      ? store.get(`task-activity:ordered:${entry.id}`)!
      : null;
    if (!includeHistory && completion && now - Date.parse(completion.recordedAt) >= RECENT_MS)
      continue;
    items.push({
      id: `ordered:${entry.id}`,
      title: store.get(`task-title:ordered:${entry.id}`)?.title ?? plain(entry.title),
      project: plain(projectId ? (projects.get(projectId)?.title ?? "") : ""),
      projectId,
      state: completion
        ? "done"
        : directActivity
          ? "working"
          : entry.gate === "continue"
            ? "queued"
            : "held",
      label: completion
        ? "Done"
        : directActivity
          ? "Working"
          : ({
              continue: "Queued",
              check: "Asks before starting",
              stopped: "Stopped",
              deferred: "On hold",
            }[entry.gate] ?? "Queued"),
      isWorking: Boolean(directActivity),
      blocked: false,
      nextWake: null,
      nextWakeAt: null,
      finishedAt: completion?.recordedAt ?? null,
      activity: (completion ?? directActivity)?.reason ?? null,
      result: completion?.reason ?? null,
      reason: null,
      next: entry.gate === "deferred" ? "Waiting for you to resume it" : null,
      progress: null,
      asked: "",
      updatedAt: (completion ?? directActivity)?.recordedAt ?? "",
      threadId: null,
      workIds: [],
      followUps: 0,
      threads: [],
      pullRequests: [],
      shipments: [],
      remaining: [],
    });
  }
  // A merged pull request means the work landed: the task is done unless something is still live.
  for (const item of items) {
    const prs = item.pullRequests ?? [];
    if (
      prs.some((pr) => pr.state === "merged") &&
      !prs.some((pr) => pr.state === "open") &&
      !LIVE_OR_SHIPPED.has(item.state)
    )
      Object.assign(item, {
        state: "done",
        label: "Merged",
        isWorking: false,
        blocked: false,
        reason: null,
        next: null,
        remaining: [],
        review: null,
      });
  }
  for (const item of items) {
    const accepted = userTaskAcceptance(store, item.id);
    if (!accepted) continue;
    Object.assign(item, {
      state: "done",
      label: "Accepted by you",
      isWorking: false,
      blocked: false,
      userAcceptedAt: accepted.recordedAt,
      finishedAt: accepted.recordedAt,
      updatedAt: accepted.recordedAt,
      result: accepted.reason,
      reason: null,
      next: null,
      activity: null,
      remaining: [],
      review: null,
    });
  }
  for (const item of items) {
    if (item.id.startsWith("issue-")) {
      const issue = store.get<TaskIssue>(`task-issue:${item.id}`);
      if (issue) {
        item.issue = {
          state: issue.state,
          labels: issue.labels,
          assignees: issue.assignees,
          commentCount: issue.commentCount,
          ...(issue.lastComment ? { lastComment: issue.lastComment } : {}),
        };
        if (issue.updatedAt > item.updatedAt) item.updatedAt = issue.updatedAt;
        // A filing is passive. Execution, holds and verified outcomes keep their own state.
        if (
          item.state === "partial" &&
          !item.blocked &&
          !item.isWorking &&
          item.workIds.length === 1 &&
          !item.threads.length
        ) {
          item.state = issue.state === "open" ? "queued" : "done";
          item.label = issue.state === "open" ? "Filed" : "Closed issue";
          item.finishedAt = issue.closedAt ?? null;
          item.reason = null;
          item.next = null;
        }
      }
    }
    applyTaskStatus(store, item);
  }
  for (const item of items) {
    const statuses = (item.workIds ?? [])
      .flatMap((id) => [
        ...store.get(`workers:${id}`, []), ...store.get(`accepted-runs:${id}`, []),
        ...requestOwners(store, id).filter(owner => owner.route === "child" &&
          owner.dispatch.startsWith("project-bot-delegate:")),
      ])
      .flatMap((worker) => {
        const receipt = store.get<{ outcome: string; reason: string; target?: { projectId: string } }>(
          `managed-closeout-worker-status:${worker.environmentId}:${worker.threadId}`,
        );
        return receipt && receipt.outcome !== "removed" &&
          (!receipt.target || receipt.target.projectId === worker.projectId) ? [receipt] : [];
      });
    if (statuses.length && item.state === "done")
      Object.assign(item, {
        label: item.label === "Merged" ? "Merged; cleanup pending" : "Cleanup pending",
        reason: statuses[0]!.reason,
        remaining: [...new Set(statuses.map((status) => status.reason))].map((title) => ({
          title,
          gate: "cleanup",
        })),
      });
  }
  for (const item of items)
    item.dismissedAt = userTaskDismissal(store, item.id)?.recordedAt ?? null;
  // A long-running task gathers follow-ups; while it works, show which one is in progress.
  for (const item of items) {
    const current = store.get(`task-current:${item.id}`)?.label?.trim();
    // Repair a clipped legacy name from its own accepted outcome label, never another task's
    // thread title. Preserve meaningful canonical names and explicit user renames.
    if (
      current &&
      incompleteTaskTitle(item.title) &&
      !incompleteTaskTitle(current) &&
      !store.get(`task-title:${item.id}`)
    )
      item.title = conciseTaskTitle(current);
    if (item.isWorking && current && conciseTaskTitle(current) !== item.title)
      item.current = conciseTaskTitle(current);
  }
  const open = items
    .filter((item) => !FINISHED.has(item.state))
    .sort(
      (a, b) =>
        ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.updatedAt.localeCompare(a.updatedAt),
    );
  const finished = items
    .filter(
      (item) =>
        FINISHED.has(item.state) &&
        (includeHistory || now - Date.parse(item.finishedAt || item.updatedAt) < RECENT_MS),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, includeHistory ? undefined : RECENT_FINISHED);
  return { items: [...open, ...finished] };
}
