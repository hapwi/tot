import { acceptedRun } from "./accepted-runs.ts";
import { conciseTaskTitle } from "./shared/task-title.ts";
import { assertTaskEvidence } from "./task-evidence.ts";
import type { TaskCheckVerifier } from "./task-checks.ts";
import { retainTaskIdentity } from "./task-identity.ts";
import { firstBy } from "./shared/first-by.ts";
import type { GoalRecord, WorkerRecord, SourceLink } from "./shared/settings.ts";
export interface GoalUpdate {
  decisions?: string[];
  risks?: string[];
  workId: string;
  coordinatorRunId: string;
  sourceWorkId?: string;
  goalWorkId?: string;
  requestId: string;
  projectId: string;
  version: number;
  title: string;
  summary: string;
  stage: string;
  done: { text: string; evidence: SourceLink & { itemId: string } }[];
  next: string[];
  parts?: {
    id: string;
    label: string;
    state: string;
    next?: string;
    ownerWorkId?: string;
    evidenceItemId?: string;
  }[];
}
type GoalUpdateReceipt = {
  goalWorkId: string;
  version: number;
  updatedAt: string;
  fingerprint: string;
};
import type { T3 } from "./t3.ts";
import { workerEnvironment } from "./connections.ts";
import { coordinatorSource, workById } from "./coordinator-source.ts";
import type { WorkRow } from "./shared/records.ts";
import type { Store } from "./store.ts";

const unfinished = new Set([
  "saved",
  "sending",
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "waiting_for_workers",
  "recovering",
  "blocked",
  "failed",
]);
const text = (value: unknown, max: number) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;
function recordedGoal(
  store: Pick<Store, "get">,
  work: WorkRow | null | undefined,
): GoalRecord | null {
  if (!work) return null;
  const environmentId = workerEnvironment(store, work.id);
  if (!environmentId || store.get("connection")?.environmentId !== environmentId) return null;
  const stored = store.get(`goal:${work.id}`);
  if (stored) return stored;
  if (store.get(`work-goal:${work.id}`) && store.get(`work-goal:${work.id}`) !== work.id)
    return null;
  const worker = store
    .get(`workers:${work.id}`, [])
    .find((w) => w.projectId && w.environmentId === workerEnvironment(store, work.id));
  if (!worker?.projectId) return null;
  return {
    workId: work.id,
    projectId: worker.projectId,
    ownerWorkId: work.id,
    currentWorkId: work.id,
    title: work.request.slice(0, 240),
    summary: "",
    done: [],
    next: [],
    revisions: [{ workId: work.id, request: work.request.slice(0, 1000), at: work.created_at }],
    version: 0,
    createdAt: work.created_at,
  };
}
export function ensureGoal(
  store: Store,
  workId: string,
  projectId: string,
  relatedWorkId = workId,
  accepted = false,
) {
  const work = workById(store, workId),
    rootId = store.get(`work-goal:${relatedWorkId}`) ?? relatedWorkId;
  const prior = recordedGoal(store, workById(store, rootId));
  const goal: GoalRecord = prior ?? {
    workId: rootId,
    projectId,
    title: workById(store, rootId)?.request.slice(0, 240) ?? work.request.slice(0, 240),
    summary: "",
    done: [],
    next: [],
    revisions: [],
    version: 0,
    createdAt: work.created_at,
  };
  if (goal.projectId !== projectId && !accepted)
    throw new Error("Related goal belongs to another project.");
  goal.projectIds = [...new Set([...(goal.projectIds ?? [goal.projectId]), projectId])];
  if (!goal.revisions.some((revision) => revision.workId === workId))
    goal.revisions.push({ workId, request: work.request.slice(0, 1000), at: work.created_at });
  goal.currentWorkId = workId;
  if (accepted) goal.ownerWorkId = workId;
  store.set(`work-goal:${workId}`, rootId);
  store.set(`goal:${rootId}`, goal);
  retainTaskIdentity(store, rootId);
  return goal;
}
export function goalCorrection(
  store: Store,
  t3: T3,
  workId: string,
  goalWorkId: string | null | undefined,
) {
  const existing = workById(store, workId);
  if (existing) {
    if ((store.get(`work-goal-correction:${workId}`) ?? null) !== (goalWorkId ?? null))
      throw new Error("This saved request belongs to a different goal correction.");
    return;
  }
  if (!goalWorkId) return;
  const root = workById(store, goalWorkId),
    goal = recordedGoal(store, root);
  if (
    !root ||
    !goal ||
    !goal.revisions.some((r) => unfinished.has(workById(store, r.workId)?.status ?? "")) ||
    store.get(`stop:${goalWorkId}`) ||
    workerEnvironment(store, goalWorkId) !== t3.connection()?.environmentId ||
    !store.get("discovery")?.projects.some((p) => p.id === goal.projectId)
  )
    throw new Error(
      "This goal is delivered, stopped, or unavailable. Send independent work as a new request.",
    );
  store.set(`work-goal-correction:${workId}`, goalWorkId);
}
export async function updateGoal(
  store: Store,
  t3: T3,
  input: GoalUpdate,
  checkVerifier?: TaskCheckVerifier,
) {
  const authority = coordinatorSource(store, t3, input);
  if (
    input.sourceWorkId &&
    input.sourceWorkId !== input.workId &&
    !(
      store.get(`work-kind:${input.sourceWorkId}`) === "provider-control" &&
      store.get(`work-source:${input.sourceWorkId}`)?.assignmentWorkId === input.workId
    )
  )
    throw new Error("Progress needs the current request as its source.");
  const rootId = input.goalWorkId ?? store.get(`work-goal:${input.workId}`) ?? input.workId;
  if (rootId !== input.workId && store.get(`work-goal:${input.workId}`) !== rootId)
    throw new Error("No accepted related goal revision is associated with this request.");
  const previous = recordedGoal(store, workById(store, rootId));
  if (
    !previous ||
    !text(input.requestId, 80) ||
    !/^[\w-]{16,80}$/.test(input.requestId) ||
    input.projectId !== previous.projectId ||
    !text(input.title, 240) ||
    !text(input.summary, 500) ||
    !["planned", "preparing", "running", "blocked", "local-review"].includes(input.stage) ||
    !Array.isArray(input.next) ||
    input.next.length > 5 ||
    input.next.some((item) => !text(item, 300)) ||
    !Array.isArray(input.done) ||
    input.done.length > 5
  )
    throw new Error(
      "Provide bounded goal progress with an accepted project, title, summary, stage, done evidence and next steps.",
    );
  const receiptKey = `goal-update:${input.workId}:${input.requestId}` as const,
    fingerprint = JSON.stringify(input);
  const receipt = store.get<GoalUpdateReceipt>(receiptKey);
  if (receipt) {
    if (receipt.fingerprint !== fingerprint)
      throw new Error("This progress request ID has different content.");
    return { ...receipt, fingerprint: undefined };
  }
  if (input.version !== previous.version)
    throw new Error("Goal revision changed. Read current progress before updating.");
  for (const field of ["decisions", "risks"] as const)
    if (
      input[field] !== undefined &&
      (!Array.isArray(input[field]) ||
        input[field]!.length > 8 ||
        input[field]!.some((entry) => !text(entry, 300)))
    )
      throw new Error("Save at most eight bounded decisions or open risks with normal progress.");
  const done = [];
  let terminalEvidence = false;
  for (const entry of input.done) {
    const e = entry.evidence;
    const worker =
      e &&
      [...new Set([input.workId, ...previous.revisions.map((r) => r.workId)])]
        .map((workId) =>
          acceptedRun(store, workId, {
            environmentId: t3.connection()?.environmentId,
            threadId: e.threadId,
            runId: e.runId,
          }),
        )
        .find((w) => w && w.projectId === input.projectId);
    if (!text(entry.text, 300) || !worker || !text(e.itemId, 1000))
      throw new Error(
        "Each done summary needs an exact accepted worker item/run evidence reference.",
      );
    // eslint-disable-next-line react-doctor/async-await-in-loop -- each done summary is checked against its exact item and the first mismatch rejects the update
    const data = await t3.call("t3_thread_read", {
      threadId: e.threadId,
      itemId: e.itemId,
      limit: 1,
      runLimit: 50,
      maxCharsPerItem: 1,
    });
    const item = data.items?.find((item) => item.itemId === e.itemId && item.runId === e.runId);
    if (
      data.thread.projectId !== input.projectId ||
      !item ||
      item.sourceThreadId !== e.threadId ||
      item.visibility !== "local" ||
      ["failed", "cancelled", "interrupted"].includes(item.status ?? "") ||
      !["command_execution", "file_change", "assistant_message", "message"].includes(item.type) ||
      (!["completed", "succeeded"].includes(item.status ?? "") &&
        !data.recentRuns?.some((run) => run.runId === e.runId && run.status === "completed"))
    )
      throw new Error("The recorded work item has no successful evidence.");
    terminalEvidence ||=
      !data.thread.activeRunId &&
      data.recentRuns?.some((run) => run.runId === e.runId && run.status === "completed");
    done.push({
      text: entry.text.trim(),
      evidence: { threadId: e.threadId, runId: e.runId, itemId: e.itemId },
    });
  }
  if (input.stage === "local-review" && (!done.length || !terminalEvidence))
    throw new Error("Local review needs actual completed work evidence.");
  if (input.stage === "local-review") {
    await checkVerifier?.verifyTask(rootId);
    assertTaskEvidence(store, rootId);
  }
  const parts = [...(previous.parts ?? [])];
  const evidenceByItem = firstBy(done, (entry) => entry.evidence.itemId);
  if (input.parts != null && (!Array.isArray(input.parts) || input.parts.length > 12))
    throw new Error("Update at most 12 requested parts at a time.");
  for (const part of input.parts ?? []) {
    if (
      !/^[a-zA-Z0-9-]{1,60}$/.test(part.id ?? "") ||
      !text(part.label, 240) ||
      !["planned", "accepted", "preparing", "running", "blocked", "local-review", "done"].includes(
        part.state,
      ) ||
      (part.next != null && !text(part.next, 300))
    )
      throw new Error(
        "Each requested part needs a stable id, label, supported state and bounded next action.",
      );
    const ownerWorkId = part.ownerWorkId ?? input.workId;
    if (!previous.revisions.some((r) => r.workId === ownerWorkId))
      throw new Error("A part owner must belong to this exact goal.");
    const owner = workById(store, ownerWorkId),
      workers = store
        .get(`workers:${ownerWorkId}`, [])
        .filter(
          (w) =>
            w.projectId === input.projectId && w.environmentId === t3.connection()?.environmentId,
        );
    const outcome = store.get("queue", []).find((q) => q.workId === ownerWorkId);
    const pending = store
      .get("pending-input-records", [])
      .some(
        (r) =>
          r.environmentId === t3.connection()?.environmentId &&
          ["pending", "unverified"].includes(r.status) &&
          workers.some((w) => w.threadId === r.threadId),
      );
    if (part.state !== "planned" && !workers.length)
      throw new Error("This requested part has no accepted owner yet.");
    if (
      (part.state === "running" &&
        !workers.some((w: { status: string }) => w.status === "running")) ||
      (part.state === "preparing" &&
        !workers.some((w: { status: string }) =>
          ["preparing", "starting", "queued"].includes(w.status),
        ))
    )
      throw new Error("The part state is not supported by its accepted runtime state.");
    if (
      part.state === "blocked" &&
      !pending &&
      !["blocked", "failed"].includes(outcome?.status ?? "") &&
      !["blocked", "failed"].includes(owner?.status ?? "")
    )
      throw new Error("No recorded blocker or pending decision supports this part.");
    if (
      part.state === "done" &&
      (outcome?.status !== "completed" || outcome?.completion !== "assessed_outcome")
    )
      throw new Error("A finished worker turn alone cannot deliver a requested part.");
    const evidence = part.evidenceItemId ? evidenceByItem.get(part.evidenceItemId) : undefined;
    if (part.state === "local-review" && (!evidence || !terminalEvidence))
      throw new Error(
        "A local-review part needs a successful terminal evidence reference from this update.",
      );
    if (part.state === "local-review") {
      // Each verification updates the task evidence used by the following acceptance checks.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      await checkVerifier?.verifyTask(ownerWorkId, [evidence!.evidence]);
      assertTaskEvidence(store, ownerWorkId, [evidence!.evidence]);
    }
    const value = {
      id: part.id,
      label: part.label.trim(),
      ownerWorkId,
      state: part.state,
      next: part.next?.trim() ?? null,
      blocker:
        part.state === "blocked"
          ? pending
            ? "A recorded decision is pending."
            : (outcome?.evidence ?? owner?.error ?? "The owner is blocked.")
          : null,
      evidence: part.state === "done" ? outcome?.evidence : (evidence ?? null),
      source: { workId: input.workId, runId: input.coordinatorRunId, requestId: input.requestId },
    };
    const index = parts.findIndex((p) => p.id === part.id);
    if (index >= 0) parts[index] = value;
    else parts.push(value);
  }
  if (parts.length > 32)
    throw new Error(
      "A goal can retain at most 32 requested parts. Keep independent outcomes separate.",
    );
  await authority.verify();
  authority.assertCurrent();
  if (recordedGoal(store, workById(store, rootId))?.version !== previous.version)
    throw new Error("Goal revision changed during progress verification.");
  const updatedAt = new Date().toISOString();
  const goal = {
    ...previous,
    ...(input.decisions === undefined
      ? {}
      : { decisions: input.decisions.map((entry) => entry.trim()) }),
    ...(input.risks === undefined ? {} : { risks: input.risks.map((entry) => entry.trim()) }),
    title: input.title.trim(),
    summary: input.summary.trim(),
    stage: input.stage,
    parts,
    done,
    next: input.next.map((s: string) => s.trim()),
    version: previous.version + 1,
    updatedAt,
    source: { workId: input.workId, runId: input.coordinatorRunId, requestId: input.requestId },
  };
  const result = { goalWorkId: rootId, version: goal.version, updatedAt, fingerprint };
  store.transaction(() => {
    store.set(`goal:${rootId}`, goal);
    store.set(receiptKey, result);
  });
  return { ...result, fingerprint: undefined };
}
/** A short task name: Tot's recorded progress title, else the routed worker thread's title, else the request's first sentence. */
export function taskTitle(
  goal: Pick<GoalRecord, "title" | "version"> | null | undefined,
  workers: Pick<WorkerRecord, "title">[],
  request = "",
) {
  if ((goal?.version ?? 0) > 0 && goal?.title) return goal.title;
  const routed = workers
    .find((worker) => worker.title)
    ?.title?.replace(/\s*\[tot:[^\]]*\]\s*$/, "")
    .trim();
  if (routed) return conciseTaskTitle(routed);
  return conciseTaskTitle(request.trim().split("\n")[0] ?? "");
}
export function goalView(store: Pick<Store, "get" | "all">, work: WorkRow | null | undefined) {
  const goal = recordedGoal(store, work);
  if (!goal) return null;
  const revisions = goal.revisions.map((r) => ({
    ...r,
    work: workById(store, r.workId),
    outcome: store.get("queue", []).find((q) => q.workId === r.workId),
  }));
  const shipped = store
    .get("release-events", [])
    .some((release) => revisions.some((r) => r.workId === release.workId));
  const complete = revisions.every(
    (r) => r.outcome?.status === "completed" && r.outcome?.completion === "assessed_outcome",
  );
  const current = revisions.at(-1),
    status =
      current?.outcome?.status === "running"
        ? current?.work?.status
        : (current?.outcome?.status ?? current?.work?.status);
  const workers = current ? store.get(`workers:${current.workId}`, []) : [];
  const executing =
    workers.some((w: { status: string }) => w.status === "running") ||
    current?.work?.status === "running";
  const preparing = workers.some((w: { status: string }) =>
    ["preparing", "starting", "queued"].includes(w.status),
  );
  const stage =
    shipped && complete
      ? "shipped"
      : status === "blocked" || status === "failed"
        ? "blocked"
        : ["cancelled", "interrupted"].includes(status ?? "")
          ? "stopped"
          : complete
            ? goal.stage === "local-review"
              ? "local-review"
              : "done"
            : goal.stage === "local-review" && !executing && !preparing
              ? "local-review"
              : executing
                ? "running"
                : preparing
                  ? "preparing"
                  : workers.length && ["waiting_for_workers", "waiting"].includes(status ?? "")
                    ? "accepted"
                    : ["preparing", "starting", "sending"].includes(status ?? "")
                      ? "preparing"
                      : (goal.stage ?? "planned");
  const parts = goal.parts?.map((part) => {
    const owner = store.get("queue", []).find((q) => q.workId === part.ownerWorkId),
      source = store.get("queue", []).find((q) => q.workId === part.source?.workId);
    return owner?.status === "completed" &&
      owner.completion === "assessed_outcome" &&
      source?.status === "completed" &&
      source.completion === "assessed_outcome"
      ? { ...part, state: "done", evidence: owner.evidence, blocker: null, next: null }
      : part;
  });
  return {
    ...goal,
    title:
      store.get(`task-title:${goal.workId}`)?.title ??
      store.get(`task-identity:${goal.workId}`)?.title ??
      taskTitle(goal, [], goal.revisions[0]?.request ?? goal.title),
    parts,
    stage,
    canRefine:
      !complete &&
      stage !== "stopped" &&
      revisions.some((r) => unfinished.has(r.work?.status ?? "")) &&
      !store.get(`stop:${work?.id}`),
    revisions: goal.revisions,
    next: complete ? [] : goal.next,
    completionEvidence: complete
      ? revisions.map((r) => ({ workId: r.workId, evidence: r.outcome?.evidence?.slice(0, 1000) }))
      : [],
  };
}
