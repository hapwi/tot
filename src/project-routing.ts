import { ownerRequestId, recordRequestOwner, requestProgress } from "./request-owner.ts";
import { automaticWriterBase, canIsolateProject, existingWorktreeBinding } from "./chat/project-history.ts";
import { verifyFreshTaskResume, taskResumeCurrent, withTaskLaunch } from "./task-resumption.ts";
import { inspectPeerHandoff, type PeerHandoffInspection } from "./peer-handoff.ts";
import type { PeerHandoffProof } from "./shared/routing.ts";
import { firstBy } from "./shared/first-by.ts";
import type { WorkspaceBinding } from "./autonomous-coordination.ts";
import type { T3 } from "./t3.ts";
import type { T3ToolInput, T3ToolOutput } from "./shared/t3-contracts.ts";
import type { WorkRow } from "./shared/records.ts";
import type { WorkerRecord } from "./shared/settings.ts";
import type { RouteInput, RouteAcceptance, ContinuationLink } from "./shared/routing.ts";
import { errorMessage, isRecord } from "./shared/json.ts";
import { workerEnvironment, assertWorker, sourceClient, retainedSource } from "./connections.ts";
import { createHash } from "node:crypto";
import { normalizeModelSelection } from "./model-options.ts";
import { defaultWorkerSelection } from "./chat/requested-provider.ts";
import { projectHandoffConflict, projectIdentity } from "./chat/specialist-routing.ts";
import { withResolvedEffort } from "./shared/reasoning-effort.ts";
import { coordinatorSource, retainUnassessedAssignment } from "./coordinator-source.ts";
import { recordTaskTarget, taskTarget, versionedTitle } from "./task-target.ts";
import { ensureGoal, goalView } from "./goal-progress.ts";
import {
  assertWriterAvailable,
  continuationGate,
  isolatedWorkspace,
  isolatesOnBusyCheckout,
  reserveAvailableScope,
  WriterBusyError,
} from "./autonomous-coordination.ts";
import type { Store } from "./store.ts";
import { checkedTaskContract, assertContractScope } from "./task-contract.ts";
import {
  mintWorkerCapability,
  workerReportingInstructions,
  workerReportingChannels,
  nativeWorkerReporting,
} from "./worker-capability.ts";
import { nativeWorkerContinuation } from "./native-worker-continuation.ts";

export function workspaceBinding(value: unknown): WorkspaceBinding {
  if (!isRecord(value))
    throw new Error(
      'Provide workspaceStrategy as an object: {type:"existing_worktree", worktreePath}, {type:"worktree", baseRef} or {type:"root"}.',
    );
  if (value.type === "root") return value as { type: "root" };
  if (typeof value.branch !== "string" || !value.branch)
    throw new Error("An isolated workspace needs an exact branch.");
  if (value.type === "existing_worktree" && typeof value.worktreePath === "string")
    return value as WorkspaceBinding;
  if (
    value.type === "worktree" &&
    typeof value.baseRef === "string" &&
    (value.startFromOrigin == null || typeof value.startFromOrigin === "boolean")
  )
    return value as WorkspaceBinding;
  throw new Error("Provide the exact native worktree path or base reference.");
}

const active = new Set([
  "saved",
  "sending",
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "waiting_for_workers",
  "recovering",
  "unverified",
]);
const unfinished = new Set([...active, "blocked", "failed"]);
const stopped = new Set(["interrupted", "cancelled"]);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const workById = (store: Store, id: string) => store.all("work", "id=?", id)[0];

/** Follow only T3's deterministic server-restart notifications, never a later arbitrary run. */
export async function restartOwner(
  store: Store,
  t3: T3,
  work: WorkRow,
  owner: WorkerRecord,
  data: T3ToolOutput<"t3_thread_read">,
): Promise<WorkerRecord | null> {
  const environmentId = t3.connection()?.environmentId,
    thread = data.thread;
  if (
    !unfinished.has(work.status) ||
    store.get(`stop:${work.id}`) ||
    owner.environmentId !== environmentId ||
    workerEnvironment(store, work.id) !== environmentId ||
    !owner.runId ||
    thread.threadId !== owner.threadId ||
    thread.projectId !== owner.projectId ||
    thread.archived ||
    thread.settled
  )
    return null;
  let runId = owner.runId;
  const runs = firstBy(data.recentRuns ?? [], (run) => run.runId),
    evidence: ContinuationLink[] = [];
  for (let step = 0; runId !== thread.latestRunId && step < 8; step++) {
    const old = runs.get(runId);
    if (
      !old ||
      store.get(`stopped-run:${runId}`) ||
      old.providerInstanceId !== thread.providerInstanceId ||
      (owner.providerInstanceId && old.providerInstanceId !== owner.providerInstanceId)
    )
      return null;
    const itemId = `turn-item:message:${encodeURIComponent(`message:restart-continuation:${runId}`)}`;
    const read: T3ToolOutput<"t3_thread_read"> = await t3.call("t3_thread_read", {
      threadId: owner.threadId,
      itemId,
      limit: 1,
      runLimit: 1,
      maxCharsPerItem: 200,
    });
    const item = read.items?.find((item: { itemId: string }) => item.itemId === itemId);
    const next = item?.runId ? runs.get(item.runId) : undefined;
    if (
      !item ||
      item.visibility !== "local" ||
      item.sourceThreadId !== owner.threadId ||
      item.type !== "notification" ||
      !item.text?.startsWith("T3 Code restarted and resumed this turn\n") ||
      !next ||
      next.ordinal !== old.ordinal + 1 ||
      next.providerInstanceId !== old.providerInstanceId ||
      next.model !== old.model ||
      store.get(`stopped-run:${next.runId}`) ||
      read.thread.latestRunId !== thread.latestRunId
    )
      return null;
    evidence.push({ from: runId, to: next.runId, itemId });
    runId = next.runId;
  }
  if (
    runId !== thread.latestRunId ||
    !evidence.length ||
    stopped.has(thread.status) ||
    store.get(`stop:${work.id}`) ||
    evidence.some(
      (link) => store.get(`stopped-run:${link.from}`) || store.get(`stopped-run:${link.to}`),
    )
  )
    return null;
  return {
    ...owner,
    runId,
    status: thread.status,
    previousRunId: owner.runId,
    continuations: [...(owner.continuations ?? []), ...evidence].slice(-16),
    continuationObservedAt: new Date().toISOString(),
  };
}

/** Recover accepted related steering first, then server-restart continuations. No sends occur here. */
export async function continuedOwner(
  store: Store,
  t3: T3,
  work: WorkRow,
  owner: WorkerRecord,
  data: T3ToolOutput<"t3_thread_read">,
): Promise<WorkerRecord | null> {
  const environmentId = t3.connection()?.environmentId,
    thread = data.thread;
  if (
    !unfinished.has(work.status) ||
    store.get(`stop:${work.id}`) ||
    owner.environmentId !== environmentId ||
    workerEnvironment(store, work.id) !== environmentId ||
    thread.threadId !== owner.threadId ||
    thread.projectId !== owner.projectId ||
    thread.archived ||
    thread.settled ||
    !owner.runId
  )
    return null;
  const notification = await nativeWorkerContinuation(store, t3, work, owner, data);
  if (notification) return notification;
  const binding = owner.routingReceipt?.startsWith("project-route:")
    ? store.get(owner.routingReceipt as `project-route:${string}`)
    : null;
  const anchor =
    binding?.phase === "accepted" &&
    binding.accepted?.threadId === owner.threadId &&
    binding.intent === "continue"
      ? binding.assignmentWorkId
      : work.id;
  const original = workById(store, anchor);
  if (
    !original ||
    !unfinished.has(original.status) ||
    store.get(`stop:${anchor}`) ||
    workerEnvironment(store, anchor) !== environmentId
  )
    return null;
  const receipts = store.db
    .prepare(
      "SELECT key,value FROM settings WHERE key LIKE 'project-route:%' AND json_extract(value,'$.assignmentWorkId')=? AND json_extract(value,'$.threadId')=? AND json_extract(value,'$.phase')='accepted' ORDER BY json_extract(value,'$.createdAt') DESC LIMIT 8",
    )
    .all(anchor, owner.threadId)
    .flatMap((row) => {
      if (typeof row.key !== "string" || !row.key.startsWith("project-route:")) return [];
      const receipt = store.get(row.key as `project-route:${string}`);
      return receipt ? [{ key: row.key, receipt }] : [];
    });
  const runs = firstBy(data.recentRuns, (run) => run.runId);
  let candidate = owner;
  for (let step = 0; candidate.runId !== thread.latestRunId && step < 8; step++) {
    const old = candidate.runId ? runs.get(candidate.runId) : undefined;
    if (!old || store.get(`stopped-run:${old.runId}`)) return null;
    const match = receipts.find(
      ({ receipt }) =>
        receipt.intent === "continue" &&
        receipt.projectId === owner.projectId &&
        receipt.accepted?.threadId === owner.threadId &&
        receipt.accepted &&
        "messageId" in receipt.accepted &&
        receipt.accepted.messageId &&
        receipt.accepted.runId &&
        runs.get(receipt.accepted.runId)?.ordinal === old.ordinal + 1,
    );
    if (!match) {
      const restarted = await restartOwner(store, t3, work, candidate, data);
      return restarted ?? (await userContinuedOwner(store, t3, work, candidate, data));
    }
    const { key, receipt } = match,
      accepted = receipt.accepted;
    if (
      !accepted ||
      !accepted.runId ||
      !("messageId" in accepted) ||
      typeof accepted.messageId !== "string"
    )
      return null;
    const relatedId = key.slice("project-route:".length).split(":")[0];
    const related = workById(store, relatedId),
      next = runs.get(accepted.runId);
    const tracked = store
      .get(`workers:${relatedId}`, [])
      .find((worker) => worker.threadId === owner.threadId && worker.routingReceipt === key);
    if (
      !next ||
      !related ||
      !tracked ||
      tracked.environmentId !== environmentId ||
      tracked.projectId !== owner.projectId ||
      workerEnvironment(store, relatedId) !== environmentId ||
      store.get(`stop:${relatedId}`) ||
      store.get(`stopped-run:${next.runId}`) ||
      next.providerInstanceId !== old.providerInstanceId ||
      next.model !== old.model ||
      (tracked.runId !== next.runId &&
        !tracked.continuations?.some((link) => link.from === next.runId))
    )
      return null;
    const itemId = `turn-item:message:${encodeURIComponent(accepted.messageId)}`;
    const read: T3ToolOutput<"t3_thread_read"> = await t3.call("t3_thread_read", {
      threadId: owner.threadId,
      itemId,
      limit: 1,
      runLimit: 1,
      maxCharsPerItem: 1,
    });
    const item = read.items?.find((item: { itemId: string }) => item.itemId === itemId);
    if (
      !item ||
      item.runId !== next.runId ||
      item.messageId !== accepted.messageId ||
      item.sourceThreadId !== owner.threadId ||
      item.visibility !== "local" ||
      item.type !== "user_message" ||
      item.createdBy !== "agent" ||
      item.creationSource !== "mcp" ||
      read.thread.latestRunId !== thread.latestRunId
    )
      return null;
    candidate = {
      ...candidate,
      runId: next.runId,
      status: next.status,
      previousRunId: owner.runId,
      acceptedContinuations: [
        ...(candidate.acceptedContinuations ?? []),
        { from: old.runId, to: next.runId, routingReceipt: key, itemId },
      ].slice(-16),
      acceptedContinuationObservedAt: new Date().toISOString(),
    };
  }
  if (
    candidate.runId !== thread.latestRunId ||
    store.get(`stop:${work.id}`) ||
    store.get(`stop:${anchor}`) ||
    candidate.acceptedContinuations?.some(
      (link) => store.get(`stopped-run:${link.from}`) || store.get(`stopped-run:${link.to}`),
    )
  )
    return null;
  return candidate;
}

/** Reconcile explicit user continuations in the same unfinished ordinary thread.
 * A provider switch is permitted only across a contiguous chain of native,
 * user-started runs. A later arbitrary/agent run is not ownership evidence.
 */
export async function userContinuedOwner(
  store: Store,
  t3: T3,
  work: WorkRow,
  owner: WorkerRecord,
  data: T3ToolOutput<"t3_thread_read">,
): Promise<WorkerRecord | null> {
  const thread = data.thread,
    environmentId = t3.connection()?.environmentId;
  if (
    !unfinished.has(work.status) ||
    store.get(`stop:${work.id}`) ||
    thread.parentThreadId ||
    thread.archived ||
    thread.settled ||
    owner.environmentId !== environmentId ||
    workerEnvironment(store, work.id) !== environmentId ||
    thread.threadId !== owner.threadId ||
    thread.projectId !== owner.projectId
  )
    return null;
  const runs = data.recentRuns ?? [],
    original = runs.find((run) => run.runId === owner.runId);
  const latest = runs.find((run) => run.runId === thread.latestRunId);
  if (
    !original ||
    !latest ||
    latest.providerInstanceId !== thread.providerInstanceId ||
    latest.ordinal <= original.ordinal ||
    latest.ordinal - original.ordinal > 49
  )
    return null;
  const chain = runs
    .filter(
      (run: { ordinal: number }) =>
        run.ordinal >= original.ordinal && run.ordinal <= latest.ordinal,
    )
    .sort((a: { ordinal: number }, b: { ordinal: number }) => a.ordinal - b.ordinal);
  if (
    chain.length !== latest.ordinal - original.ordinal + 1 ||
    stopped.has(latest.status) ||
    chain.some((run) => store.get(`stopped-run:${run.runId}`))
  )
    return null;
  const retainedLinks = [
    ...(owner.continuations ?? []),
    ...(owner.acceptedContinuations ?? []),
    ...(owner.userContinuations ?? []),
  ];
  const stoppedEvidence = () =>
    retainedLinks.some(
      (link) => store.get(`stopped-run:${link.from}`) || store.get(`stopped-run:${link.to}`),
    );
  if (stoppedEvidence()) return null;
  const predecessors = firstBy(chain, (run) => run.ordinal);
  const needed = new Map(chain.slice(1).map((run) => [run.runId, run])),
    evidence = [],
    restarts = [];
  let afterPosition: number | undefined;
  for (let page = 0; needed.size && page < 8; page++) {
    const read: T3ToolOutput<"t3_thread_read"> = await t3.call("t3_thread_read", {
      threadId: owner.threadId,
      view: "messages",
      limit: 100,
      runLimit: 1,
      maxCharsPerItem: 64,
      ...(afterPosition == null ? {} : { afterPosition }),
    });
    if (
      read.thread?.latestRunId !== thread.latestRunId ||
      read.thread.projectId !== owner.projectId ||
      read.thread.archived ||
      read.thread.settled
    )
      return null;
    for (const item of read.items ?? []) {
      const run = item.runId ? needed.get(item.runId) : null;
      if (!run) continue;
      const previous = predecessors.get(run.ordinal - 1);
      if (!previous) return null;
      const resumePrefix = `limit-resume:${owner.threadId}:${previous.runId}:`;
      const resetAt = item.messageId?.startsWith(resumePrefix)
        ? Number(item.messageId.slice(resumePrefix.length).split(":")[0])
        : NaN;
      // T3 emits this server-authored input only for an armed native budget recovery.
      // Bind it to the failed predecessor and its reset window, not merely the thread.
      const nativeBudgetResume =
        item.creationSource === "server" &&
        previous.status === "failed" &&
        previous.providerInstanceId === run.providerInstanceId &&
        previous.model === run.model &&
        Number.isSafeInteger(resetAt) &&
        resetAt > Date.parse(previous.completedAt ?? "") &&
        resetAt <= Date.parse(run.requestedAt) &&
        item.text === "Continue where you left off." &&
        item.itemId === `turn-item:message:${encodeURIComponent(item.messageId!)}`;
      if (
        item.type !== "user_message" ||
        item.createdBy !== "user" ||
        (!["web", "mobile"].includes(item.creationSource ?? "") && !nativeBudgetResume) ||
        item.visibility !== "local" ||
        item.sourceThreadId !== owner.threadId ||
        !item.messageId ||
        item.updatedAt !== run.requestedAt
      )
        continue;
      evidence.push({
        from: previous.runId,
        to: run.runId,
        itemId: item.itemId,
        providerInstanceId: run.providerInstanceId,
      });
      needed.delete(run.runId);
    }
    if (!read.hasMore || read.nextPosition == null || read.nextPosition === afterPosition) break;
    afterPosition = read.nextPosition;
  }
  for (const run of needed.values()) {
    const previous = predecessors.get(run.ordinal - 1);
    if (!previous) return null;
    const itemId = `turn-item:message:${encodeURIComponent(`message:restart-continuation:${previous.runId}`)}`;
    // eslint-disable-next-line react-doctor/async-await-in-loop -- verify each missing link before accepting the complete continuation chain
    const read = await t3.call("t3_thread_read", {
      threadId: owner.threadId,
      itemId,
      limit: 1,
      runLimit: 1,
      maxCharsPerItem: 200,
    });
    const item = read.items?.find((item) => item.itemId === itemId);
    if (
      read.thread.latestRunId !== thread.latestRunId ||
      read.thread.projectId !== owner.projectId ||
      item?.runId !== run.runId ||
      item.visibility !== "local" ||
      item.sourceThreadId !== owner.threadId ||
      item.type !== "notification" ||
      !item.text?.startsWith("T3 Code restarted and resumed this turn\n") ||
      run.providerInstanceId !== previous.providerInstanceId ||
      run.model !== previous.model
    )
      return null;
    restarts.push({ from: previous.runId, to: run.runId, itemId });
    needed.delete(run.runId);
  }
  if (
    needed.size ||
    store.get(`stop:${work.id}`) ||
    stoppedEvidence() ||
    chain.some((run) => store.get(`stopped-run:${run.runId}`))
  )
    return null;
  return {
    ...owner,
    runId: latest.runId,
    status: thread.status,
    providerInstanceId: latest.providerInstanceId,
    previousRunId: owner.runId,
    continuations: [...(owner.continuations ?? []), ...restarts].slice(-50),
    userContinuations: [...(owner.userContinuations ?? []), ...evidence].slice(-50),
    userContinuationObservedAt: new Date().toISOString(),
  };
}

// One-time repair evidence explicitly identified by the user in the 0.4.0 assignment.
// Other legacy transport-loss records cannot be unlocked by an agent-provided transcript.
const legacySchemaRejections = new Map([
  [
    "project-route:749c49ad-3e0b-47e4-a394-387cb35d0500:streamer-local-update-749c49ad-r1",
    {
      fingerprint: "c02a642a01c240b0cc604a9cdf8978fbac27a79a9203b845a0a083dc04c44bb8",
      itemId: "turn-item:provider:codex:native-item:exec-268fa50f-74f6-4e20-a605-464a1aded7e5",
    },
  ],
  [
    "project-route:6e8db21d-1b0f-4a33-bb3c-cb69f4f84c66:streamer-pane-reload-6e8db21d-r1",
    {
      fingerprint: "c0ffd4d250784c845f8f285b5c509c82e0a22707bd9aba420ac9ce961fd129bf",
      itemId: "turn-item:provider:codex:native-item:exec-769d85e1-d18e-48f3-92d7-fff874b200de",
    },
  ],
]);

// Turn completion does not establish assignment completion. Ownership is the
// exact tracked run, never a project match or a linked historical PR.
export async function projectOwner(
  store: Store,
  t3: T3,
  workId: string,
  threadId: string,
  {
    reopen = false,
    shipment = false,
    ordinaryOnly = true,
    manualContinuation = null,
    peerInspection,
    continueRetainedRequest,
  }: {
    reopen?: boolean;
    shipment?: boolean;
    ordinaryOnly?: boolean;
    manualContinuation?: RouteInput["manualContinuation"];
    peerInspection?: PeerHandoffInspection;
    continueRetainedRequest?: () => boolean;
  } = {},
) {
  const savedWork = workById(store, workId),
    work = savedWork && retainUnassessedAssignment(store, savedWork);
  const tracked = store
    .get(`workers:${workId}`, [])
    .filter((worker) => worker.threadId === threadId);
  if (!work || !tracked.length)
    throw new Error(
      "No exact assignment owner is tracked. Inspect the original assignment; do not reuse a project-matching thread.",
    );
  assertWorker(store, t3, workId);
  if (tracked.some((owner) => owner.environmentId !== t3.connection()?.environmentId))
    throw new Error("The tracked owner environment is ambiguous.");
  const data = await t3.call("t3_thread_read", {
    threadId,
    limit: 1,
    runLimit: 50,
    maxCharsPerItem: manualContinuation ? 2000 : 1,
    ...(manualContinuation ? { itemId: manualContinuation.itemId } : {}),
  });
  const thread = data.thread;
  let owner: WorkerRecord | null | undefined = tracked.find(
    (worker) => worker.runId && worker.runId === thread.latestRunId,
  );
  let peerHandoff: PeerHandoffProof | undefined;
  if (peerInspection) {
    const original = tracked.find(
      (worker) => worker.runId === peerInspection.selection.anchorRunId,
    );
    if (!original) throw new Error("No accepted original anchor belongs to this peer handoff.");
    peerHandoff = await inspectPeerHandoff(store, t3, work, original, data, peerInspection);
    owner = original;
  }
  if (!owner && !manualContinuation) {
    for (const previous of tracked.slice(-8).reverse()) {
      owner =
        (await continuedOwner(store, t3, work, previous, data)) ??
        (await userContinuedOwner(store, t3, work, previous, data));
      if (owner) break;
    }
  }
  if (manualContinuation) {
    const item = data.items?.find((item) => item.itemId === manualContinuation.itemId);
    const previous = tracked.find((worker) =>
      data.recentRuns?.some((run) => run.runId === worker.runId && run.status === "failed"),
    );
    if (
      !previous ||
      !["blocked", "failed"].includes(work.status) ||
      thread.latestRunId !== manualContinuation.runId ||
      thread.activeRunId !== manualContinuation.runId ||
      !item ||
      item.runId !== manualContinuation.runId ||
      item.createdBy !== "user" ||
      !["web", "mobile"].includes(item.creationSource ?? "") ||
      item.type !== "user_message" ||
      store.get(`stopped-run:${previous.runId}`) ||
      stopped.has(previous.status)
    )
      throw new Error(
        "The exact user-started continuation of failed unfinished work could not be verified.",
      );
    owner = {
      ...previous,
      runId: manualContinuation.runId,
      status: thread.status,
      previousRunId: previous.runId,
      manualSourceItemId: item.itemId,
    };
  }
  if (!owner)
    throw new Error(
      "The owner has moved to another run. Inspect its current assignment before routing.",
    );
  if (
    workerEnvironment(store, workId) !== t3.connection()?.environmentId ||
    owner.environmentId !== t3.connection()?.environmentId
  )
    throw new Error("The owner belongs to another or unverified environment.");
  if (
    thread.threadId !== threadId ||
    thread.projectId !== owner.projectId ||
    (ordinaryOnly && thread.parentThreadId) ||
    thread.archived
  )
    throw new Error("The owner is not an available ordinary thread in the expected project.");
  let openShipment = false;
  if (shipment && work.status === "completed" && !thread.settled) {
    const linked = await t3.call("list_thread_pull_requests", { threadId });
    openShipment = linked.pullRequests?.some((pr) => pr.state === "open") === true;
  }
  // A told worker result can complete its work row before Tot evaluates the user's whole request.
  // Only the live caller focused on that exact retained request can continue the accepted thread.
  const retained =
    ["completed", "awaiting_request_review"].includes(work.status) &&
    !store.get(`closed-worker:${owner.environmentId}:${threadId}`) &&
    !store.get(`merged-worker-closeout:${owner.environmentId}:${threadId}`) &&
    continueRetainedRequest?.();
  if (!reopen && (thread.settled || (!unfinished.has(work.status) && !openShipment && !retained)))
    throw new Error(
      "This assignment is historical. New independent work requires a fresh ordinary project thread.",
    );
  if (
    !reopen &&
    (store.get(`stop:${workId}`) ||
      store.get(`stopped-run:${owner.runId}`) ||
      stopped.has(thread.status) ||
      stopped.has(owner.status))
  )
    throw new Error(
      "The owner was stopped. Only an explicit request to resume this exact thread can continue it.",
    );
  if (
    (owner.continuationObservedAt ||
      owner.acceptedContinuationObservedAt ||
      owner.userContinuationObservedAt) &&
    !tracked.some((worker) => worker.runId === owner.runId)
  ) {
    const all = store.get(`workers:${workId}`, []);
    store.set(`workers:${workId}`, [
      ...all.filter((worker) => worker.threadId !== threadId),
      owner,
    ]);
  }
  return { work, owner, thread, ...(peerHandoff ? { peerHandoff } : {}) };
}

export class ProjectRouter {
  store: Store;
  t3: T3;
  inflight = new Map<string, Promise<RouteAcceptance>>();

  constructor(store: Store, t3: T3) {
    this.store = store;
    this.t3 = t3;
    this.inflight = new Map();
  }
  dispatch(input: RouteInput) {
    // Serialize routes within a request/project, including different route IDs.
    const key = JSON.stringify([input.workId, input.projectId]);
    if (this.inflight.has(key))
      throw new Error(
        "A route for this assignment/project is in progress. Reconcile it before dispatching again.",
      );
    const correction = this.store.get(`work-goal-correction:${input.workId}`);
    const pending = (
      correction && input.intent === "new"
        ? withTaskLaunch(this.store, correction, () => this.route(input))
        : this.route(input)
    ).finally(() => this.inflight.delete(key));
    this.inflight.set(key, pending);
    return pending;
  }
  async reconcileRejection({
    input,
    rejectionItemId,
  }: {
    input: RouteInput;
    rejectionItemId: string;
  }) {
    const { store, t3 } = this;
    if (!input?.workId || !input.routeId || !rejectionItemId)
      throw new Error("Provide the exact original input and its T3 rejectionItemId.");
    const key = `project-route:${input.workId}:${input.routeId}` as const,
      saved = store.get(key),
      work = workById(store, input.workId);
    if (
      !saved ||
      saved.accepted ||
      saved.intent !== "new" ||
      saved.fingerprint !== hash(input) ||
      !work?.thread_id ||
      workerEnvironment(store, work.id) !== t3.connection()?.environmentId
    )
      throw new Error("This is not an unaccepted route in the saved environment.");
    if (saved.phase === "rejected") return saved;
    const authorized = legacySchemaRejections.get(key);
    if (
      !authorized ||
      authorized.fingerprint !== saved.fingerprint ||
      authorized.itemId !== rejectionItemId
    )
      throw new Error(
        "This legacy route has no user-confirmed pre-dispatch rejection. Preserve uncertain acceptance.",
      );
    const page = await sourceClient(store, t3, work).call("t3_thread_read", {
      threadId: work.thread_id,
      itemId: rejectionItemId,
      view: "activity",
      limit: 1,
      runLimit: 1,
      maxCharsPerItem: 30000,
    });
    const item = page.items?.find((item) => item.itemId === rejectionItemId);
    const output = item?.text?.match(/\n400 (\{"error":.*\})\s*$/);
    let error: unknown;
    try {
      const value: unknown = JSON.parse(output?.[1] ?? "null");
      error = isRecord(value) ? value.error : undefined;
    } catch {}
    if (
      !item ||
      item.textTruncated ||
      item.sourceThreadId !== work.thread_id ||
      item.visibility !== "local" ||
      item.type !== "command_execution" ||
      item.status !== "completed" ||
      item.runId !== input.coordinatorRunId ||
      !item.text?.includes(input.routeId) ||
      typeof error !== "string" ||
      !error.startsWith("Invalid parameters for tool 't3_thread_launch':") ||
      !error.includes("modelSelection")
    )
      throw new Error(
        "The exact pre-dispatch schema rejection could not be verified. Network errors remain uncertain.",
      );
    const found = await t3.call("t3_thread_list", {
      projectId: saved.projectId,
      titleContains: `[tot:${input.routeId}]`,
      includeSubagents: true,
      limit: 100,
    });
    if (
      found.projectId !== saved.projectId ||
      found.nextCursor != null ||
      found.threads?.length !== 0
    )
      throw new Error(
        "T3 may have accepted this launch. Preserve the route and reconcile its thread.",
      );
    const current = store.get(key);
    if (
      workerEnvironment(store, work.id) !== t3.connection()?.environmentId ||
      current?.fingerprint !== saved.fingerprint ||
      current.accepted
    )
      throw new Error("The route changed during reconciliation.");
    const result = {
      ...current,
      phase: "rejected",
      decision: hash({ ...input, modelSelection: undefined, coordinatorRunId: undefined }),
      error,
      rejectionEvidence: {
        threadId: work.thread_id,
        itemId: rejectionItemId,
        runId: item.runId,
        projectId: saved.projectId,
        observedAt: new Date().toISOString(),
      },
    };
    store.set(key, result);
    return result;
  }
  /**
   * The T3 environment that runs this request's project work. A request binds to one environment on
   * its first worker; later routes follow it, so a project on another computer needs a new request.
   * Starting or reopening work is refused on an environment turned off for new work, while
   * continuing an existing owner there stays allowed.
   */
  workerFor(input: RouteInput) {
    const { store, t3 } = this;
    const roles = t3.roles;
    if (!roles) return t3;
    const bound = workerEnvironment(store, input.workId);
    const workers = store.get(`workers:${input.workId}`, []);
    const started = workers.length > 0;
    // Accepted workers pin the request to their environment, even if the binding key was lost.
    const pinned = workers.find((worker) => worker.environmentId)?.environmentId ?? bound;
    let client = t3;
    if (input.intent === "new" && !(pinned && started)) {
      const target = roles.resolveProject(input.projectId, input.environmentId);
      if (target.environmentId !== bound)
        store.set(`work-worker-environment:${input.workId}`, target.environmentId);
      client = target.client;
    } else if (pinned) client = roles.forEnvironment(pinned);
    const environmentId = client.connection()?.environmentId;
    if (input.intent === "new" || input.intent === "reopen") roles.forNewWork(environmentId);
    if (
      input.intent === "new" &&
      started &&
      !client.catalog()?.projects?.some((project) => project.id === input.projectId)
    )
      throw new Error(
        "This request already runs on another computer. Ask for this project as a separate request.",
      );
    return client;
  }
  async route(input: RouteInput) {
    const { store } = this;
    const {
      workId,
      coordinatorRunId,
      projectId,
      workspaceRoot,
      intent,
      threadId,
      assignmentWorkId = workId,
      routeId,
      message,
    } = input;
    if (
      !["new", "continue", "reopen"].includes(intent) ||
      !/^[a-zA-Z0-9-]{16,80}$/.test(routeId ?? "") ||
      !message?.trim() ||
      message.length > 30000
    )
      throw new Error(
        "Provide intent (new/continue/reopen), a stable routeId and a bounded task message.",
      );
    if (store.get(`task-closed:${workId}`) || store.get(`task-closed:${assignmentWorkId}`))
      throw new Error("This task was closed out. Start a fresh task and thread.");
    const authority = coordinatorSource(store, this.t3, input);
    const { target: work, assertCurrent: current } = authority;
    const t3 = this.workerFor(input);
    const environmentId = assertWorker(store, t3, workId);
    if (input.environmentId != null && input.environmentId !== environmentId)
      throw new Error("The routing target environment changed.");
    const recovery = input.sourceWorkId != null && input.sourceWorkId !== workId;
    if (
      recovery &&
      (intent !== "continue" ||
        assignmentWorkId !== workId ||
        input.manualContinuation ||
        input.purpose)
    )
      throw new Error("Dependency recovery only continues the exact original unfinished owner.");
    const correction = store.get(`work-goal-correction:${workId}`),
      correctionGoal = correction && requestProgress(store, correction);
    const freshResume = Boolean(
      intent === "new" &&
      correction &&
      (await verifyFreshTaskResume(store, t3, workId, correction)),
    );
    if (
      correctionGoal &&
      !freshResume &&
      (intent !== "continue" || assignmentWorkId !== correctionGoal.ownerWorkId)
    )
      throw new Error("This goal correction must continue its exact accepted unfinished owner.");
    if (
      input.manualContinuation &&
      (intent !== "continue" ||
        !/\b(?:restarted|resumed|continued)\b/i.test(work.request) ||
        !input.manualContinuation.runId ||
        !input.manualContinuation.itemId)
    )
      throw new Error(
        "Manual continuation tracking requires the recorded user restart and exact run/message identities.",
      );
    if (
      input.purpose != null &&
      (input.purpose !== "shipment" || !/\b(?:ship|release|merge)\b/i.test(work.request))
    )
      throw new Error("Shipment routing requires shipping authority in the recorded user request.");
    const key = `project-route:${workId}:${routeId}` as const,
      fingerprint = hash(input),
      previous = store.get(key);
    if (
      previous?.phase === "rejected" &&
      previous.decision &&
      previous.decision !==
        hash({ ...input, modelSelection: undefined, coordinatorRunId: undefined })
    )
      throw new Error("Use a new routeId for a different routing decision.");
    if (previous) {
      if (previous.environmentId && previous.environmentId !== environmentId)
        throw new Error("This saved route belongs to another environment.");
      if (previous.phase !== "rejected" && previous.fingerprint !== fingerprint)
        throw new Error("This routeId belongs to another routing decision.");
      // A failed route can already name the thread T3 returned. Only a finished acceptance replays.
      if (previous.phase === "accepted" && previous.accepted) return previous.accepted;
      if (previous.phase !== "rejected")
        throw new Error(
          "Routing acceptance is uncertain. Inspect T3 and this saved route before retrying; do not launch a duplicate.",
        );
    }
    const slot = `project-route-owner:${workId}:${projectId}` as const,
      pendingRoute = store.get(slot);
    if (pendingRoute && !["accepted", "rejected"].includes(store.get(pendingRoute)?.phase ?? ""))
      throw new Error(
        "A prior route for this assignment/project has uncertain acceptance. Reconcile it instead of using a new routeId.",
      );
    if (
      !store.get(t3.discoveryKey)?.projects.some((project) => project.id === projectId) ||
      (work.project_id !== "__workspace__" && work.project_id !== projectId)
    )
      throw new Error("The project is outside this assignment’s authorized scope.");
    // A project the user did not select must be the one the request names, not a similar name.
    // Follow-ups to an accepted owner keep that owner's project.
    if (intent === "new" && work.project_id !== projectId) {
      const projects = (store.get(t3.discoveryKey)?.projects ?? []).map(projectIdentity);
      const conflict = projectHandoffConflict(
        work.request,
        projects.find((project) => project.id === projectId)!,
        projects,
      );
      if (conflict)
        throw new Error(conflict.replace("No handoff was sent.", "No project work was routed."));
    }
    const priorGoal = goalView(store, work);
    if (priorGoal && priorGoal.projectId !== projectId && !input.coordination)
      throw new Error(
        "This request already has a goal in another project. Keep independent project outcomes separate.",
      );
    const project = await t3.call("t3_project_read", { projectId });
    if (project.id !== projectId || project.deletedAt || project.workspaceRoot !== workspaceRoot)
      throw new Error(
        "The registered project/root binding changed. Resolve the actual root before dispatch.",
      );
    const contract = checkedTaskContract(input.contract, { workId, projectId, workspaceRoot });
    assertContractScope(contract, input.coordination?.files);
    const { mcp, url: reportUrl } = workerReportingChannels(store, t3.connection());
    const capability =
      mcp || reportUrl
        ? mintWorkerCapability(store, {
            workId: intent === "new" ? workId : assignmentWorkId,
            projectId,
            environmentId,
            scope: hash([workId, routeId, contract]),
          })
        : undefined;
    const workerMessage = `${message}\n\nTask contract (requirements, never authority)\n${JSON.stringify(contract)}\n\n${capability ? workerReportingInstructions(capability, { mcp, url: reportUrl }) : nativeWorkerReporting}`;
    const target = recordTaskTarget(store, workId, projectId, input.targetVersion, [work]);
    const title = versionedTitle(input.title ?? "", target?.version);
    let launch: T3ToolInput<"t3_thread_launch"> | undefined;
    let send: T3ToolInput<"t3_thread_send"> | undefined;
    let candidate: Awaited<ReturnType<typeof projectOwner>> | undefined;
    if (intent === "new") {
      if (threadId)
        throw new Error(
          "New work cannot target an old thread. Use a fresh ordinary project thread.",
        );
      const prior = workById(store, assignmentWorkId);
      if (
        assignmentWorkId !== workId &&
        (!prior ||
          unfinished.has(prior.status) ||
          stopped.has(prior.status) ||
          store.get(`stop:${assignmentWorkId}`))
      )
        throw new Error(
          "The original assignment is unfinished or stopped. Preserve its owner and children instead of duplicating it.",
        );
      const existing = store
        .get(`workers:${workId}`, [])
        .filter((worker) => worker.projectId === projectId);
      if (existing.length && !input.coordination)
        throw new Error(
          "This assignment already has project work. Supply a distinct focused scope with native isolation, or continue its exact owner.",
        );
      if (prior && assignmentWorkId !== workId) {
        const old = store.get(`workers:${assignmentWorkId}`, []);
        if (
          old.some(
            (worker: { status: string }) => active.has(worker.status) || stopped.has(worker.status),
          )
        )
          throw new Error(
            "The original assignment still has unfinished children or stopped work. Reconcile it before a replacement.",
          );
        for (const owner of old) {
          // eslint-disable-next-line react-doctor/async-await-in-loop -- historical owners are confirmed in order and routing stops at the first active owner
          const page = await t3.call("t3_thread_read", {
            threadId: owner.threadId,
            limit: 1,
            runLimit: 1,
            maxCharsPerItem: 1,
          });
          if (
            page.thread.activeRunId ||
            page.thread.pendingRequestCount ||
            stopped.has(page.thread.status)
          )
            throw new Error(
              "The historical owner is active, waiting or stopped. Reconcile the original assignment first.",
            );
        }
      }
      // New writers start in their own worktree so the project checkout stays free; the project
      // checkout itself is an explicit choice. The request keeps its original shape for hashing.
      const requestedWorkspace = input.workspaceStrategy;
      const localProject = t3.connection()?.owner === "tot";
      const reusedCheckout = localProject
        ? await existingWorktreeBinding(workspaceRoot, requestedWorkspace)
        : null;
      const singleProject = localProject && !reusedCheckout && !projectId.startsWith("tot-group:");
      const base = singleProject && !requestedWorkspace && !input.coordination?.dependsOn?.length && !contract.readOnly
        ? await automaticWriterBase(workspaceRoot)
        : undefined;
      const localRootRequired = base === null ||
        (base === undefined && singleProject && !(await canIsolateProject(workspaceRoot, requestedWorkspace)));
      if (reusedCheckout) input.workspaceStrategy = reusedCheckout;
      input.workspaceStrategy ??= { type: "root" };
      if (
        !input.title?.trim() ||
        input.title.length > 160 ||
        typeof input.workspaceStrategy?.type !== "string" ||
        !["root", "worktree", "existing_worktree"].includes(input.workspaceStrategy.type)
      )
        throw new Error("Provide a concise title and explicit native workspaceStrategy.");

      if (`${title} [tot:${routeId}]`.length > 160)
        throw new Error("The title and route marker together must fit 160 characters.");
      launch = {
        projectId,
        workspaceStrategy: localRootRequired
          ? { type: "root" }
          : requestedWorkspace
            ? workspaceBinding(input.workspaceStrategy)
            : { ...isolatedWorkspace(workId), ...(base && { baseRef: base.baseRef }) },
        title: `${title} [tot:${routeId}]`,
        message: base?.offline ? workerMessage + "\nUsing the cached origin default. Refresh and verify against the live default before integration." : workerMessage,
      };
      // An omitted model uses the same known evidence as native launches, so the worker's effort is
      // recorded rather than left to T3's default. The saved route keeps the request's own shape.
      const catalog = await t3.call("orchestrator_capabilities");
      const fallback = input.modelSelection
        ? null
        : defaultWorkerSelection(store, work.request, catalog.providers, projectId);
      const model = catalog.providers
        .find((provider) => provider.providerInstanceId === fallback?.instanceId)
        ?.models.find((item) => item.id === fallback?.model);
      if (input.modelSelection)
        launch.modelSelection = normalizeModelSelection(input.modelSelection, catalog);
      else if (fallback && model)
        launch.modelSelection = normalizeModelSelection(
          { ...fallback, options: withResolvedEffort(fallback.options, model) },
          catalog,
        );
    } else {
      if (!threadId) throw new Error("An exact owner threadId is required.");
      if (store.get(`closed-worker:${environmentId}:${threadId}`))
        throw new Error("This task was closed out. Start a fresh task and thread.");
      if (intent === "reopen") {
        // The model cannot grant itself a reopen by setting a boolean. Require
        // action-specific authority in the original, app-recorded user request.
        if (
          !/\b(?:resume|reopen|unsettle|continue)\b/i.test(work.request) ||
          !work.request.includes(threadId)
        )
          throw new Error(
            "Explicit reopen requires the exact threadId and resume/reopen instruction in the recorded user request.",
          );
      }
      const gate = continuationGate(store, assignmentWorkId);
      if (gate && intent !== "reopen") throw new Error(gate);
      if (intent !== "reopen") await assertWriterAvailable(store, assignmentWorkId, threadId, t3);
      candidate = await projectOwner(store, t3, assignmentWorkId, threadId, {
        reopen: intent === "reopen",
        shipment: input.purpose === "shipment" && /\b(?:ship|release|merge)\b/i.test(work.request),
        manualContinuation: input.manualContinuation,
      });
      if (candidate.thread.projectId !== projectId)
        throw new Error("The owner belongs to another project.");
      if (
        intent === "reopen" &&
        (candidate.thread.activeRunId || candidate.thread.pendingRequestCount)
      )
        throw new Error(
          "The requested reopen target is busy or waiting. Preserve its current run.",
        );

      send = {
        threadId,
        message: workerMessage,
        mode: "auto",
        clientRequestId: `tot-route-${hash([environmentId, workId, routeId]).slice(0, 40)}`,
      };
    }
    const verifiedSource = await authority.verify();
    const source = { thread: verifiedSource.thread };
    if (recovery) {
      if (!candidate || !threadId)
        throw new Error("Dependency recovery requires the exact accepted owner.");
      if (
        candidate.thread.activeRunId ||
        candidate.thread.pendingRequestCount ||
        candidate.thread.settled ||
        !["completed", "idle"].includes(candidate.thread.status)
      )
        throw new Error("The dependency owner is busy, waiting, stopped, or not terminal.");
      const pending = await t3.call("t3_pending_request_list", { threadId });
      if (!Array.isArray(pending.requestIds) || pending.requestIds.length)
        throw new Error("The dependency owner has pending or unverifiable decisions.");
      let cursor: number | null = 0,
        pages = 0;
      const descendants = new Set([threadId]),
        rows: T3ToolOutput<"t3_thread_list">["threads"] = [];
      do {
        const page: T3ToolOutput<"t3_thread_list"> = await t3.call("t3_thread_list", {
          projectId,
          includeSubagents: true,
          limit: 100,
          cursor,
        });
        rows.push(...page.threads);
        cursor = page.nextCursor;
        if (++pages >= 20 && cursor != null)
          throw new Error("Dependency child inspection is incomplete.");
      } while (cursor != null);
      for (let i = 0; i < rows.length; i++)
        for (const row of rows)
          if (row.parentThreadId && descendants.has(row.parentThreadId))
            descendants.add(row.threadId);
      if (
        rows.some(
          (row) =>
            row.threadId !== threadId &&
            descendants.has(row.threadId) &&
            (row.activeRunId ||
              row.pendingRequestCount ||
              active.has(row.status) ||
              stopped.has(row.status)),
        )
      )
        throw new Error("The dependency owner has active, waiting, or stopped children.");
    }
    const modes = ["approval-required", "auto-accept-edits", "auto", "full-access"];
    if (
      candidate &&
      (!modes.includes(source.thread.runtimeMode ?? "") ||
        !modes.includes(candidate.thread.runtimeMode ?? "") ||
        modes.indexOf(candidate.thread.runtimeMode ?? "") >
          modes.indexOf(source.thread.runtimeMode ?? ""))
    )
      throw new Error("The target owner would expand the coordinator’s permissions.");
    const catalog = await t3.call("orchestrator_capabilities");
    const ceiling = catalog.runtimeMode ?? "approval-required";
    if (
      !modes.includes(ceiling) ||
      !modes.includes(source.thread.runtimeMode ?? "") ||
      (candidate && modes.indexOf(candidate.thread.runtimeMode ?? "") > modes.indexOf(ceiling))
    )
      throw new Error("The worker connection cannot authorize the target runtime mode.");
    if (modes.indexOf(source.thread.runtimeMode ?? "") > modes.indexOf(ceiling))
      throw new Error(
        "The normal worker grant is narrower than the coordinator’s requested execution mode. Renew the worker grant or choose an explicitly supported mode.",
      );
    if (launch) {
      launch.runtimeMode = source.thread
        .runtimeMode as T3ToolInput<"t3_thread_launch">["runtimeMode"];
      launch.interactionMode = source.thread
        .interactionMode as T3ToolInput<"t3_thread_launch">["interactionMode"];
    }
    const ownerAvailable = () => {
      if (
        intent !== "reopen" &&
        candidate &&
        (store.get(`stop:${assignmentWorkId}`) ||
          store.get(`stopped-run:${candidate.owner.runId}`) ||
          [
            ...(candidate.owner.continuations ?? []),
            ...(candidate.owner.acceptedContinuations ?? []),
          ].some(
            (link) => store.get(`stopped-run:${link.from}`) || store.get(`stopped-run:${link.to}`),
          ))
      )
        throw new Error("The assignment owner was stopped during routing.");
    };
    current();
    ownerAvailable();
    if (freshResume && !taskResumeCurrent(store, workId, correction!))
      throw new Error("The task resumption changed before dispatch.");
    if (intent === "new") {
      const reserve = (workspace: WorkspaceBinding) =>
        reserveAvailableScope(store, t3, {
          workId,
          projectId,
          environmentId,
          receiptKey: key,
          workspace,
          scope: input.coordination ?? {
            key: workId,
            files: ["*"],
            dependsOn: [],
            integrationOwnerWorkId: workId,
          },
        });
      const requested = workspaceBinding(
        launch?.workspaceStrategy ?? input.workspaceStrategy ?? { type: "root" },
      );
      try {
        await reserve(requested);
      } catch (error) {
        // New work never waits for another writer: it starts now in its own worktree.
        if (!(error instanceof WriterBusyError) || !isolatesOnBusyCheckout(requested) || !launch)
          throw error;
        if (t3.connection()?.owner === "tot" && !projectId.startsWith("tot-group:") && !(await canIsolateProject(workspaceRoot)))
          throw error;
        const isolated = isolatedWorkspace(workId);
        await reserve(isolated);
        launch.workspaceStrategy = isolated;
      }
    }
    store.set(key, {
      contract,
      ...(capability
        ? { reportingCapabilityHash: createHash("sha256").update(capability).digest("hex") }
        : {}),
      fingerprint,
      decision: hash({ ...input, modelSelection: undefined, coordinatorRunId: undefined }),
      intent,
      projectId,
      assignmentWorkId,
      threadId,
      environmentId,
      source: verifiedSource.provenance,
      workspaceStrategy: launch?.workspaceStrategy ?? null,
      coordination: input.coordination ?? null,
      phase: "dispatching",
      createdAt: new Date().toISOString(),
    });
    store.set(slot, key);
    let accepted: RouteAcceptance,
      dispatchAttempted = false,
      returned: RouteAcceptance | undefined;
    try {
      if (candidate?.thread.settled && threadId)
        await t3.call("t3_thread_organize", { threadId, action: "unsettle" });
      current();
      ownerAvailable();
      dispatchAttempted = true;
      if (input.manualContinuation && candidate && threadId)
        accepted = {
          threadId,
          runId: candidate.thread.activeRunId,
          projectId,
          status: candidate.thread.status,
          delivery: "observed-user-continuation",
        };
      else if (launch) accepted = await t3.call("t3_thread_launch", launch);
      else if (send) accepted = await t3.call("t3_thread_send", send);
      else throw new Error("The routing command was not prepared.");
      // Keep the id before later checks: a throw here must not leave phase "dispatching".
      if (accepted.threadId) returned = accepted;
      if (
        (accepted.projectId && accepted.projectId !== projectId) ||
        (intent !== "new" && accepted.threadId !== threadId) ||
        !accepted.threadId
      )
        throw new Error("T3 returned a different routing identity; reconcile the saved route.");
      // A preparing launch may not yet have a run. Retain its thread identity;
      // normal reconciliation resolves the exact run without another launch.
      store.transaction(() => {
        if (input.manualContinuation && candidate) {
          const original = workById(store, assignmentWorkId);
          if (
            !original ||
            !["blocked", "failed"].includes(original.status) ||
            store.get(`stop:${assignmentWorkId}`) ||
            store.get(`stopped-run:${candidate.owner.previousRunId}`) ||
            store.get(`stopped-run:${accepted.runId}`) ||
            !store
              .get(`workers:${assignmentWorkId}`, [])
              .some(
                (worker) =>
                  worker.threadId === threadId && worker.runId === candidate.owner.previousRunId,
              )
          )
            throw new Error(
              "The original assignment changed or stopped during continuation verification.",
            );
        }
        store.set(key, { ...store.get(key), phase: "accepted", accepted });
        const workers = store.get(`workers:${workId}`, []);
        store.set(`workers:${workId}`, [
          ...workers.filter((worker) => worker.threadId !== accepted.threadId),
          {
            threadId: accepted.threadId,
            runId: accepted.runId,
            status: accepted.status ?? "preparing",
            environmentId,
            projectId,
            projectTitle: project.title,
            title: title ?? candidate?.thread.title,
            targetVersion: taskTarget(store, workId, projectId)?.version,
            originRunId: coordinatorRunId,
            sourceEnvironmentId: verifiedSource.provenance.environmentId,
            assignmentWorkId,
            routingReceipt: key,
          },
        ]);
        store.set(`waiting-workers:${workId}:${coordinatorRunId}`, true);
        const relatedWorkId =
          intent === "continue"
            ? assignmentWorkId
            : (store.get(`work-goal-correction:${workId}`) ?? workId);
        const ownerId = ownerRequestId(store, relatedWorkId);
        ensureGoal(store, workId, projectId, relatedWorkId, true);
        // The accepted run records which request owns this work; no mapping row is written.
        if (accepted.runId)
          for (const requestId of new Set([workId, ownerId]))
            recordRequestOwner(store, {
              requestId,
              ownerRequestId: ownerId,
              environmentId,
              threadId: accepted.threadId,
              runId: accepted.runId,
              projectId,
            });
        if (input.manualContinuation && candidate) {
          const original = workById(store, assignmentWorkId);
          if (!original) throw new Error("The original assignment is no longer available.");
          const tracked = store.get(`workers:${assignmentWorkId}`, []);
          store.set(`workers:${assignmentWorkId}`, [
            ...tracked.filter((worker) => worker.threadId !== threadId),
            { ...candidate.owner, routingReceipt: key },
          ]);
          store.set(`waiting-workers:${assignmentWorkId}:${original.run_id}`, true);
          store.put("work", {
            ...original,
            status: "waiting_for_workers",
            result: null,
            error: null,
            updated_at: new Date().toISOString(),
          });
          const queue = store.get("queue", []),
            entry = queue.find((item) => item.workId === assignmentWorkId);
          if (entry) {
            entry.status = "running";
            entry.completion = null;
            entry.blockKind = null;
            entry.updatedAt = new Date().toISOString();
            store.set("queue", queue);
          }
        }
        if (recovery && retainedSource(store, work, authority.source)) {
          const currentWork = authority.source;
          const worker = store
            .get(`workers:${workId}`, [])
            .find((worker) => worker.routingReceipt === key);
          if (!worker) throw new Error("The routed worker is no longer available.");
          const currentWorkers = store.get(`workers:${currentWork.id}`, []);
          store.set(`workers:${currentWork.id}`, [
            ...currentWorkers.filter((owner) => owner.threadId !== worker.threadId),
            worker,
          ]);
          store.set(`waiting-workers:${currentWork.id}:${currentWork.run_id}`, true);
        }
        if (recovery) {
          const original = workById(store, workId);
          if (!original) throw new Error("The original assignment is no longer available.");
          store.put("work", {
            ...original,
            status: "waiting_for_workers",
            result: null,
            error: null,
            updated_at: new Date().toISOString(),
          });
          store.set(`waiting-workers:${workId}:${original.run_id}`, true);
          const queue = store.get("queue", []),
            entry = queue.find((item) => item.workId === workId);
          if (entry) {
            entry.status = "running";
            entry.completion = null;
            entry.blockKind = null;
            entry.updatedAt = new Date().toISOString();
            store.set("queue", queue);
          }
        }
        if (input.purpose === "shipment") store.set(`release-required:${workId}`, true);
      });
      return accepted;
    } catch (error) {
      const phase =
        !dispatchAttempted || (isRecord(error) && error.nonAccepted === true)
          ? "rejected"
          : "uncertain";
      store.set(key, {
        ...store.get(key),
        phase,
        ...(phase === "uncertain" && returned?.threadId
          ? { threadId: returned.threadId, accepted: returned }
          : {}),
        error: errorMessage(error).slice(0, 2000),
        rpcCode: isRecord(error) ? (error.rpcCode ?? null) : null,
        observedAt: new Date().toISOString(),
      });
      throw error;
    }
  }
}
