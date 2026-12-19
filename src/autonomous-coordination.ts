import { ownerRequestId } from "./request-owner.ts";
import { observeTaskEvents, type TaskEventKind } from "./task-events.ts";
import type { RoutineEvent } from "./routine-events.ts";
import { pendingUpdateRun } from "./chat/restart-ownership.ts";
import { generationCache } from "./generation-cache.ts";
import { taskChangeCurrent } from "./task-change.ts";
import { retryFailure, retryExhaustedMessage } from "./retry-policy.ts";
import { isExplicitLink } from "./task-pull-requests.ts";
import { isRecord, objectJson } from "./shared/json.ts";
import { createHash } from "node:crypto";
import type { Store, ReadStore } from "./store.ts";
import { lifecycleSnapshot, taskLifecycle, taskRows } from "./task-lifecycle.ts";
import type { T3 } from "./t3.ts";
import { completedShipmentRun } from "./shipment-closeout.ts";

/** Another change is writing in this checkout. It names that work, so a new change can wait for it. */
export class WriterBusyError extends Error {
  readonly blockingWorkId: string;
  constructor(message: string, blockingWorkId: string) {
    super(message);
    this.name = "WriterBusyError";
    this.blockingWorkId = blockingWorkId;
  }
}

/**
 * A fresh branch and worktree for new work whose checkout another writer holds, so it starts now
 * beside that writer instead of waiting. It branches from the checkout's committed HEAD, never
 * from the other writer's uncommitted edits.
 */
export function isolatedWorkspace(workId: string): Extract<WorkspaceBinding, { type: "worktree" }> {
  const suffix = createHash("sha256")
    .update(`${workId}:${Date.now()}:${Math.random()}`)
    .digest("hex")
    .slice(0, 10);
  // Flat, not `tot/...`: an existing branch named `tot` would block every ref nested under it.
  return { type: "worktree", branch: `tot-work-${suffix}`, baseRef: "HEAD" };
}

/** Only brand-new work in the project's own checkout moves into its own worktree. */
export const isolatesOnBusyCheckout = (workspace: WorkspaceBinding) => workspace.type === "root";

export const lifecycleStatus = (store: ReadStore, id: string): string | null => {
  const receipt = taskLifecycle(store, id);
  return receipt &&
    typeof receipt === "object" &&
    "status" in receipt &&
    typeof receipt.status === "string"
    ? receipt.status
    : null;
};
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const canonicalTaskId = (store: Pick<ReadStore, "get">, id: string): string =>
  ownerRequestId(store, id);
export interface AcceptedOwner {
  threadId: string;
  runId: string;
  projectId: string;
  environmentId: string;
  status: string;
  assignmentWorkId?: string;
  providerInstanceId?: string;
  delegatedFrom?: unknown;
  routingReceipt?: string;
}

/** A worker whose accepted contract is read-only holds no checkout, so it never blocks a writer. */
export function readOnlyWorker(
  store: Pick<ReadStore, "get">,
  worker: Pick<AcceptedOwner, "routingReceipt">,
): boolean {
  if (!worker.routingReceipt?.startsWith("native-mcp:")) return false;
  const receipt = store.get(worker.routingReceipt as `native-mcp:${string}`) as
    | { contract?: { readOnly?: boolean } }
    | null
    | undefined;
  return receipt?.contract?.readOnly === true;
}
/**
 * Where each accepted worker thread does its work, for routing related follow-ups to the right
 * owner: the project checkout, its own worktree branch, or read-only beside the writers.
 */
export function workerCheckouts(store: Store): Map<string, string> {
  const checkouts = new Map<string, string>();
  for (const row of store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'focused-scope:*'")
    .all()) {
    const reservation = JSON.parse(String(row.value)) as {
      receiptKey?: string;
      workspace?: WorkspaceBinding;
    };
    const threadId = reservation.receiptKey
      ? (
          store.get(reservation.receiptKey as `native-mcp:${string}`) as {
            accepted?: { threadId?: string };
          } | null
        )?.accepted?.threadId
      : undefined;
    const workspace = reservation.workspace;
    if (threadId && workspace && workspace.type !== "root")
      checkouts.set(threadId, `worktree on branch ${workspace.branch}`);
  }
  return checkouts;
}

interface Plan {
  items: { workId?: string; gate: string; title?: string }[];
}
export function continuationGate(
  store: ReadStore, workId: string, options?: { deletedWorker?: boolean },
): string | null {
  const id = canonicalTaskId(store, workId);
  const rows = taskRows(store, id);
  if (
    !options?.deletedWorker && rows.some(
      (work) =>
        store.get(`stop:${work.id}`) ||
        ["interrupted", "cancelled", "rolled_back"].includes(work.status) ||
        (store.get<AcceptedOwner[]>(`workers:${work.id}`, []) ?? []).some(
          (worker) =>
            store.get(`stopped-run:${worker.runId}`) ||
            (["interrupted", "cancelled", "rolled_back"].includes(worker.status) &&
              !(
                worker.status === "cancelled" &&
                pendingUpdateRun(store, worker.environmentId, worker.threadId, worker.runId)
              )),
        ),
    )
  )
    return "Explicitly stopped. Await the user’s exact resume instruction.";
  if (
    rows.some((work) =>
      (store.get<AcceptedOwner[]>(`workers:${work.id}`, []) ?? []).some(
        (worker) =>
          worker.status === "cancelled" &&
          pendingUpdateRun(store, worker.environmentId, worker.threadId, worker.runId),
      ),
    )
  )
    return "Waiting for the backend's saved update continuation. Reconcile that exact run; do not redispatch.";
  const hold = store
    .get<Plan>("ordered-work")
    ?.items.find(
      (item) =>
        item.workId &&
        canonicalTaskId(store, item.workId) === id &&
        ["deferred", "stopped", "check"].includes(item.gate),
    );
  const change = store.get(`task-change:${workId}`);
  if (
    change &&
    !taskChangeCurrent(store, workId, id) &&
    (store.get("ordered-work")?.items ?? []).some(
      (item) =>
        item.workId &&
        rows.some((row) => row.id === item.workId) &&
        ["deferred", "stopped", "check", "cancelled"].includes(item.gate),
    )
  )
    return "The bounded change ended or its pause changed. Preserve the task's current gate.";
  if (hold?.gate === "deferred" && taskChangeCurrent(store, workId, id)) return null;
  return hold
    ? `${hold.title ?? "This scope"} is ${hold.gate === "check" ? "waiting for a user decision" : "on manual hold"}.`
    : null;
}

export interface FocusedScope {
  key: string;
  files: string[];
  integrationOwnerWorkId: string;
  dependsOn: string[];
}
export type WorkspaceBinding =
  | { type: "root" }
  | { type: "worktree"; branch: string; baseRef: string; startFromOrigin?: boolean }
  | { type: "existing_worktree"; worktreePath: string; branch: string };
interface Reservation {
  workId: string;
  projectId: string;
  environmentId: string;
  scope: FocusedScope;
  workspace: WorkspaceBinding;
  receiptKey: string;
  recordedAt: string;
}
interface Receipt {
  phase?: string;
  accepted?: { threadId: string; runId?: string | null };
  assignmentWorkId?: string;
}
export function focusedScope(value: FocusedScope, workId: string): FocusedScope {
  if (
    !value ||
    !/^[a-zA-Z0-9_-]{1,80}$/.test(value.key) ||
    !Array.isArray(value.files) ||
    !value.files.length ||
    value.files.length > 64 ||
    value.files.some(
      (path) =>
        typeof path !== "string" ||
        !path ||
        path.length > 240 ||
        path.startsWith("/") ||
        path.split("/").includes(".."),
    ) ||
    !Array.isArray(value.dependsOn) ||
    value.dependsOn.length > 32 ||
    value.dependsOn.includes(workId) ||
    !value.integrationOwnerWorkId
  )
    throw new Error(
      "A focused scope needs a stable key, relative file boundaries, dependencies and one integration owner.",
    );
  return { ...value, files: [...new Set(value.files)], dependsOn: [...new Set(value.dependsOn)] };
}
const sameCheckout = (a: WorkspaceBinding, b: WorkspaceBinding) =>
  a.type === "root"
    ? b.type === "root"
    : b.type !== "root" &&
      (a.branch === b.branch ||
        (a.type === "existing_worktree" &&
          b.type === "existing_worktree" &&
          a.worktreePath === b.worktreePath));
const ownerKey = (owner: AcceptedOwner) =>
  digest([owner.environmentId, owner.threadId, owner.runId]);
const trackedWriter = ["preparing", "queued", "starting", "running", "waiting"];
export function reserveFocusedScope(
  store: Store,
  input: Omit<Reservation, "recordedAt">,
  idleReceipts: Set<string> = new Set(),
  retiredReceipts: Set<string> = new Set(),
  availableOwners: Set<string> = new Set(),
): void {
  const scope = {
      ...focusedScope(input.scope, input.workId),
      integrationOwnerWorkId: canonicalTaskId(store, input.scope.integrationOwnerWorkId),
    },
    id = canonicalTaskId(store, input.workId);
  const gate = continuationGate(store, input.workId);
  if (gate) throw new Error(gate);
  if (!store.all("work", "id=?", scope.integrationOwnerWorkId).length)
    throw new Error("Choose an existing integration owner.");
  if (
    (input.workspace.type === "worktree" &&
      (!input.workspace.branch || !input.workspace.baseRef)) ||
    (input.workspace.type === "existing_worktree" &&
      (!input.workspace.worktreePath.startsWith("/") || !input.workspace.branch))
  )
    throw new Error("Provide an explicit native workspace binding.");
  for (const dependency of scope.dependsOn)
    if (!["done", "shipped"].includes(lifecycleStatus(store, dependency) ?? ""))
      throw new Error("A focused prerequisite has not reached assessed delivery.");
  const records = store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'focused-scope:*'")
    .all()
    .map((row) => {
      const value = objectJson(String(row.value));
      if (
        typeof value.receiptKey !== "string" ||
        typeof value.workId !== "string" ||
        typeof value.projectId !== "string" ||
        typeof value.environmentId !== "string" ||
        typeof value.recordedAt !== "string" ||
        !isRecord(value.scope) ||
        typeof value.scope.key !== "string" ||
        typeof value.scope.integrationOwnerWorkId !== "string" ||
        !Array.isArray(value.scope.files) ||
        !value.scope.files.every((path) => typeof path === "string") ||
        !Array.isArray(value.scope.dependsOn) ||
        !value.scope.dependsOn.every((id) => typeof id === "string") ||
        !isRecord(value.workspace)
      )
        throw new Error(
          "The saved focused scope is invalid. Reconcile its owner before reserving another writer.",
        );
      const workspace = value.workspace;
      const binding: WorkspaceBinding =
        workspace.type === "root"
          ? { type: "root" }
          : workspace.type === "worktree" &&
              typeof workspace.branch === "string" &&
              typeof workspace.baseRef === "string"
            ? {
                type: "worktree",
                branch: workspace.branch,
                baseRef: workspace.baseRef,
                ...(typeof workspace.startFromOrigin === "boolean"
                  ? { startFromOrigin: workspace.startFromOrigin }
                  : {}),
              }
            : workspace.type === "existing_worktree" &&
                typeof workspace.branch === "string" &&
                typeof workspace.worktreePath === "string"
              ? {
                  type: "existing_worktree",
                  branch: workspace.branch,
                  worktreePath: workspace.worktreePath,
                }
              : (() => {
                  throw new Error("The saved focused workspace is invalid.");
                })();
      return {
        receiptKey: value.receiptKey,
        workId: value.workId,
        projectId: value.projectId,
        environmentId: value.environmentId,
        recordedAt: value.recordedAt,
        scope: {
          key: value.scope.key,
          integrationOwnerWorkId: value.scope.integrationOwnerWorkId,
          files: value.scope.files,
          dependsOn: value.scope.dependsOn,
        },
        workspace: binding,
      } satisfies Reservation;
    });
  for (const previous of records) {
    if (previous.environmentId !== input.environmentId || previous.receiptKey === input.receiptKey)
      continue;
    const receipt = store.get<Receipt>(previous.receiptKey);
    if (receipt?.phase === "rejected") continue;
    // Older close-outs removed the receipt after verifying the worker was idle and deleting
    // its thread, but left the checkout reservation. An unresolved receipt still blocks.
    if (!receipt && store.get(`task-closed:${previous.workId}`)) continue;
    const idle = idleReceipts.has(previous.receiptKey);
    if (
      idle &&
      (retiredReceipts.has(previous.receiptKey) ||
        ["done", "shipped", "superseded"].includes(lifecycleStatus(store, previous.workId) ?? ""))
    )
      continue;
    if (
      canonicalTaskId(store, previous.workId) === id &&
      canonicalTaskId(store, previous.scope.integrationOwnerWorkId) !== scope.integrationOwnerWorkId
    )
      throw new Error("All focused tracks must retain one integration owner.");
    if (canonicalTaskId(store, previous.workId) === id && previous.scope.key === scope.key) {
      const owner = store.get<Receipt>(previous.receiptKey)?.accepted?.threadId;
      throw new Error(
        owner
          ? `This task already has a worker. Send the change to it instead: worker_t3_thread_send with threadId ${owner}.`
          : "This unfinished focused scope already has an owner. Continue its accepted thread.",
      );
    }
    if (
      !idle &&
      previous.projectId === input.projectId &&
      sameCheckout(previous.workspace, input.workspace)
    )
      throw new WriterBusyError(
        "Another unfinished writer owns this checkout. Use authorized native isolation or sequence the work.",
        previous.workId,
      );
  }
  if (input.workspace.type === "root")
    for (const work of store.all("work"))
      for (const worker of store.get<AcceptedOwner[]>(`workers:${work.id}`, []) ?? []) {
        if (
          worker.environmentId === input.environmentId &&
          worker.projectId === input.projectId &&
          !worker.delegatedFrom &&
          !readOnlyWorker(store, worker) &&
          trackedWriter.includes(worker.status) &&
          !availableOwners.has(ownerKey(worker)) &&
          !records.some(
            (reservation) =>
              store.get<Receipt>(reservation.receiptKey)?.accepted?.threadId === worker.threadId,
          )
        )
          throw new WriterBusyError(
            "An existing writer has no verified isolated scope. Sequence its checkout before launching another writer.",
            work.id,
          );
      }
  store.set(`focused-scope:${digest(input.receiptKey)}`, {
    ...input,
    scope,
    recordedAt: new Date().toISOString(),
  });
}

// Checkout ownership is an execution fact, separate from outcome assessment or shipment.
// Recheck it for every dispatch; never turn a saved task status into a permanent lease release.
const terminalRun = ["completed", "failed", "interrupted", "cancelled", "rolled_back"];
interface NativeWriter {
  failedRunId?: string;
  idle: boolean;
  retired?: boolean;
  worktreePath?: string | null;
}
// A writer is idle only when T3 shows no active run, pending input or queued input and a settled latest run.
// Any terminal outcome releases the checkout; a failed or interrupted history is not a write.
// A worker still recorded as unfinished must also show its exact accepted run, so an unseen dispatch stays protected.
async function nativeWriter(
  t3: T3,
  owner: AcceptedOwner,
  acceptedRunId = owner.runId,
): Promise<NativeWriter> {
  const page = await t3.call("t3_thread_read", {
    threadId: owner.threadId,
    limit: 1,
    runLimit: 50,
    maxCharsPerItem: 1,
  });
  const latest = page.recentRuns?.find((candidate) => candidate.runId === page.thread.latestRunId);
  const accepted = page.recentRuns?.find((candidate) => candidate.runId === acceptedRunId);
  const run = page.recentRuns?.find((candidate) => candidate.runId === owner.runId);
  const ordered = (from: typeof run, to: typeof run) =>
    from &&
    to &&
    (from.runId === to.runId ||
      (Number.isSafeInteger(from.ordinal) &&
        Number.isSafeInteger(to.ordinal) &&
        from.ordinal < to.ordinal));
  if (page.thread.threadId !== owner.threadId || page.thread.projectId !== owner.projectId)
    return { idle: false };
  const unknown = { idle: false, worktreePath: page.thread.worktreePath };
  if (
    page.thread.activeRunId ||
    page.thread.pendingRequestCount !== 0 ||
    !latest ||
    !terminalRun.includes(latest.status) ||
    (owner.status !== "completed" &&
      (!accepted ||
        !terminalRun.includes(accepted.status) ||
        !run ||
        !terminalRun.includes(run.status) ||
        !ordered(accepted, run) ||
        !ordered(run, latest)))
  )
    return unknown;
  const [pending, queue] = await Promise.all([
    t3.call("t3_pending_request_list", { threadId: owner.threadId }),
    t3.call("t3_queue_list", { threadId: owner.threadId, limit: 1 }),
  ]);
  const idle =
    Array.isArray(pending.requestIds) &&
    !pending.requestIds.length &&
    Array.isArray(queue.items) &&
    !queue.items.length &&
    queue.nextCursor == null;
  return {
    idle,
    failedRunId: idle && latest.status === "failed" ? latest.runId : undefined,
    retired: idle && Boolean(page.thread.settled || page.thread.archived),
    worktreePath: page.thread.worktreePath,
  };
}

/** The previous writer may be replaced only while its exact provider-limit snooze is still armed. */
export function snoozedWriter(
  store: Store,
  workId: string,
  projectId: string,
  environmentId: string,
  nextProvider: string,
) {
  const id = canonicalTaskId(store, workId);
  const wait = store.get(`task-budget-wait:${id}`);
  if (
    !wait ||
    wait.workId !== workId ||
    wait.projectId !== projectId ||
    wait.environmentId !== environmentId ||
    wait.phase !== "waiting" ||
    wait.providerInstanceId === nextProvider ||
    !wait.runId ||
    continuationGate(store, workId)
  )
    return null;
  const inspection = store.get(`budget-inspection:${id}:${wait.runId}`);
  if (
    inspection?.phase !== "armed" ||
    inspection.nativeRecovery !== "snoozed" ||
    inspection.threadId !== wait.threadId ||
    inspection.runId !== wait.runId ||
    !(Date.parse(inspection.resetAt ?? "") > Date.now())
  )
    return null;
  return (
    store
      .get(`workers:${workId}`, [])
      .find(
        (owner) =>
          owner.environmentId === environmentId &&
          owner.projectId === projectId &&
          owner.threadId === wait.threadId &&
          owner.runId === wait.runId &&
          owner.status === "failed" &&
          owner.routingReceipt?.startsWith("native-mcp:"),
      ) ?? null
  );
}

export async function reserveAvailableScope(
  store: Store,
  t3: T3,
  input: Omit<Reservation, "recordedAt">,
  replacement?: { receiptKey: string; runId: string; provider: string },
): Promise<void> {
  const snapshot = () => {
    const reservations = store.db
      .prepare("SELECT value FROM settings WHERE key GLOB 'focused-scope:*'")
      .all()
      .map((row) => objectJson(String(row.value)) as unknown as Reservation)
      .filter(
        (reservation) =>
          reservation.projectId === input.projectId &&
          reservation.environmentId === input.environmentId,
      );
    const owners = store
      .statement(
        "SELECT s.value FROM settings s JOIN work w ON w.id = substr(s.key, 9) WHERE s.key GLOB 'workers:*' ORDER BY s.key",
      )
      .all()
      .flatMap((row) => (JSON.parse(String(row.value)) ?? []) as AcceptedOwner[])
      .filter((owner) => owner.environmentId === input.environmentId);
    const bound = new Set<string>(),
      relevant = new Set<string>();
    const checks = reservations.flatMap((reservation) => {
      const receipt = store.get<Receipt>(reservation.receiptKey);
      if (receipt?.accepted?.threadId) bound.add(receipt.accepted.threadId);
      if (
        !reservation.workspace ||
        (!sameCheckout(reservation.workspace, input.workspace) &&
          canonicalTaskId(store, reservation.workId) !== canonicalTaskId(store, input.workId))
      )
        return [];
      if (receipt?.accepted?.threadId) relevant.add(receipt.accepted.threadId);
      return [[reservation, receipt?.phase, receipt?.accepted]];
    });
    const checkedOwners = owners.filter(
      (owner) =>
        relevant.has(owner.threadId) ||
        (input.workspace.type === "root" &&
          owner.projectId === input.projectId &&
          !bound.has(owner.threadId) &&
          trackedWriter.includes(owner.status)),
    );
    return {
      owners,
      reservations,
      basis: digest([
        checks,
        checkedOwners.map((owner) => [
          ownerKey(owner),
          owner.status,
          owner.projectId,
          owner.delegatedFrom,
          owner.routingReceipt,
        ]),
      ]),
    };
  };
  const { owners, reservations, basis } = snapshot();
  const idle = new Set<string>();
  const retired = new Set<string>();
  let replaced = false;
  const availableOwners = new Set<string>();
  for (const reservation of reservations) {
    if (
      reservation.environmentId !== input.environmentId ||
      reservation.projectId !== input.projectId ||
      !reservation.workspace ||
      (!sameCheckout(reservation.workspace, input.workspace) &&
        canonicalTaskId(store, reservation.workId) !== canonicalTaskId(store, input.workId))
    )
      continue;
    const receipt = store.get<Receipt>(reservation.receiptKey);
    if (receipt?.phase !== "accepted" || !receipt.accepted?.threadId) continue;
    const acceptedOwners = owners.filter(
      (owner) =>
        owner.environmentId === input.environmentId &&
        owner.threadId === receipt.accepted!.threadId,
    );
    if (
      !acceptedOwners.length ||
      acceptedOwners.some((owner) => owner.projectId !== input.projectId || !owner.runId)
    )
      continue;
    const statuses = await Promise.all(
      acceptedOwners.map((owner) =>
        nativeWriter(t3, owner, receipt.accepted!.runId ?? owner.runId),
      ),
    );
    if (statuses.every((status) => status.idle)) idle.add(reservation.receiptKey);
    if (
      replacement?.receiptKey === reservation.receiptKey &&
      reservation.workId === input.workId &&
      reservation.scope.key === input.scope.key &&
      statuses.every((status) => status.idle && status.failedRunId === replacement.runId)
    ) {
      replaced = true;
      retired.add(reservation.receiptKey);
    } else if (statuses.every((status) => status.retired)) retired.add(reservation.receiptKey);
  }
  if (input.workspace.type === "root")
    for (const owner of owners) {
      if (
        owner.environmentId !== input.environmentId ||
        owner.projectId !== input.projectId ||
        owner.delegatedFrom ||
        !trackedWriter.includes(owner.status) ||
        reservations.some(
          (reservation) =>
            reservation.environmentId === input.environmentId &&
            store.get<Receipt>(reservation.receiptKey)?.accepted?.threadId === owner.threadId,
        )
      )
        continue;
      // Owner probes are checked against the shared reservation snapshot one RPC at a time.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      const status = await nativeWriter(t3, owner);
      if (status.idle || status.worktreePath) availableOwners.add(ownerKey(owner));
    }
  if (t3.connection()?.environmentId !== input.environmentId || basis !== snapshot().basis)
    throw new Error("Checkout ownership changed during native completion verification.");
  if (
    replacement &&
    (!replaced ||
      snoozedWriter(store, input.workId, input.projectId, input.environmentId, replacement.provider)
        ?.runId !== replacement.runId)
  )
    throw new Error("The prior worker is no longer idle at its recorded provider limit.");
  reserveFocusedScope(store, input, idle, retired, availableOwners);
}

export async function assertWriterAvailable(
  store: Store,
  workId: string,
  threadId: string,
  t3: T3,
): Promise<void> {
  const owners = store.get<AcceptedOwner[]>(`workers:${workId}`, []) ?? [];
  const target = owners.find((owner) => owner.threadId === threadId);
  if (!target) throw new Error("No exact accepted writer belongs to this task.");
  // Read-only research shares the checkout with writers and never waits for them.
  if (readOnlyWorker(store, target)) return;
  const reservations = store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'focused-scope:*'")
    .all()
    .map((row) => JSON.parse(String(row.value)) as Reservation);
  const binding = reservations.find(
    (reservation) => store.get<Receipt>(reservation.receiptKey)?.accepted?.threadId === threadId,
  );
  for (const work of store.all("work"))
    for (const worker of store.get<AcceptedOwner[]>(`workers:${work.id}`, []) ?? []) {
      if (
        worker.threadId === threadId ||
        worker.delegatedFrom ||
        readOnlyWorker(store, worker) ||
        worker.environmentId !== target.environmentId ||
        worker.projectId !== target.projectId ||
        !["preparing", "queued", "starting", "running", "waiting", "completed"].includes(
          worker.status,
        )
      )
        continue;
      const other = reservations.find(
        (reservation) =>
          store.get<Receipt>(reservation.receiptKey)?.accepted?.threadId === worker.threadId,
      );
      if (
        sameCheckout(binding?.workspace ?? { type: "root" }, other?.workspace ?? { type: "root" })
      ) {
        const before = digest(store.get(`workers:${work.id}`));
        // Each probe revalidates and updates shared accepted-worker ownership before the next.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        const native = await nativeWriter(t3, worker);
        // Without a recorded reservation, a native worktree is not the root checkout.
        const isolated =
          !other && (binding?.workspace.type ?? "root") === "root" && !!native.worktreePath;
        if (
          (native.idle || isolated) &&
          t3.connection()?.environmentId === target.environmentId &&
          before === digest(store.get(`workers:${work.id}`))
        )
          continue;
        throw new WriterBusyError(
          "Another accepted worker is writing in this checkout. Wait for its result or use authorized native isolation.",
          work.id,
        );
      }
    }
}

export type WakeKind = "timer" | "usage-reset" | "pr-checks" | "prerequisite" | "result";
export interface WakeRequest {
  workId: string;
  /** Both absent: the task itself owns the wake, through the verified Tot Chat session. */
  threadId?: string;
  runId?: string;
  kind: WakeKind;
  reason: string;
  at: string;
  timeZone: string;
  identity: string;
  dependsOn?: string[];
}
export interface DurableWake extends WakeRequest {
  key: string;
  environmentId: string;
  projectId: string;
  phase: "waiting" | "queued" | "accepted" | "held" | "obsolete";
  owner?: "task";
  sessionId?: string;
  blockedReason?: string;
  recordedAt: string;
  inboxKey?: string;
}
interface InboxReceipt {
  phase: string;
  inputId?: string;
  error?: string;
  nextAttemptAt?: string;
}
export function taskWakes(store: Pick<Store, "db">, workIds: string[]): DurableWake[] {
  if (!workIds.length) return [];
  return store.db
    .prepare(
      `SELECT value FROM settings WHERE key GLOB 'task-wake:*'
        AND json_extract(value,'$.workId') IN (SELECT value FROM json_each(?))
        AND json_extract(value,'$.phase') IS NOT 'obsolete'
        AND json_extract(value,'$.phase') IS NOT 'accepted' ORDER BY key`,
    )
    .all(JSON.stringify(workIds))
    .map((row) => JSON.parse(String(row.value)) as DurableWake)
    .sort((a, b) => a.at.localeCompare(b.at));
}
export class AutonomousCoordination {
  // The routine's pending run and this observation commit together. Defer any wake until both
  // are durable; an admission error must leave the same observation available to retry.
  onPullRequestEvent?: (event: RoutineEvent, deferWake: (wake: () => void) => void) => void;
  readonly store: Store;
  readonly environment: () => string | undefined;
  readonly clock: () => number;
  constructor(store: Store, environment: () => string | undefined, clock = Date.now) {
    this.store = store;
    this.environment = environment;
    this.clock = clock;
  }
  // The verified current Tot Chat conversation. A task-owned wake outlives any worker.
  coordinatorSession() {
    const id = this.store.get("chat-current-session"),
      session = id ? this.store.get(`chat-session:${id}`) : null;
    if (!session || session.backend !== "tot-t3")
      throw new Error("A task-owned wake needs the verified current Tot Chat session.");
    return session;
  }
  schedule(value: unknown): DurableWake {
    const taskOwned = isRecord(value) && value.threadId === undefined && value.runId === undefined;
    if (
      !isRecord(value) ||
      !["workId", "kind", "identity", "reason", "at", "timeZone"].every(
        (key) => typeof value[key] === "string" && value[key],
      ) ||
      (!taskOwned &&
        !["threadId", "runId"].every((key) => typeof value[key] === "string" && value[key])) ||
      (value.dependsOn !== undefined &&
        (!Array.isArray(value.dependsOn) || !value.dependsOn.every((id) => typeof id === "string")))
    )
      throw new Error(
        "A wake needs its exact owner, event identity, reason, absolute time and timezone.",
      );
    const input = value as unknown as WakeRequest;
    if (
      !["timer", "usage-reset", "pr-checks", "prerequisite", "result"].includes(input.kind) ||
      !input.identity ||
      input.identity.length > 200 ||
      !input.reason?.trim() ||
      input.reason.length > 500 ||
      !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(input.at) ||
      !Number.isFinite(Date.parse(input.at))
    )
      throw new Error(
        "A wake needs an event identity, reason and an absolute time with timezone offset.",
      );
    // eslint-disable-next-line react-doctor/js-hoist-intl -- constructing the formatter validates this request's time zone
    new Intl.DateTimeFormat("en", { timeZone: input.timeZone }).format();
    const work = this.store.all("work", "id=?", input.workId)[0];
    let ownerEnvironment: string | undefined, projectId: string | undefined, session;
    if (taskOwned) {
      if (!work) throw new Error("A task-owned wake needs an existing task.");
      if (
        ["cancelled", "interrupted", "rolled_back"].includes(work.status) ||
        this.store.get(`stop:${work.id}`) ||
        ["done", "shipped", "superseded"].includes(lifecycleStatus(this.store, work.id) ?? "")
      )
        throw new Error("A task-owned wake needs unfinished, unstopped work.");
      session = this.coordinatorSession();
      ownerEnvironment = session.environmentId;
      projectId = work.project_id;
    } else {
      const owner = (this.store.get<AcceptedOwner[]>(`workers:${input.workId}`, []) ?? []).find(
        (worker) =>
          worker.threadId === input.threadId &&
          worker.runId === input.runId &&
          worker.environmentId === this.environment(),
      );
      if (!owner)
        throw new Error("A wake must retain an exact accepted owner in the connected environment.");
      ownerEnvironment = owner.environmentId;
      projectId = owner.projectId;
    }
    const key = (
      taskOwned
        ? `task-wake:${digest([canonicalTaskId(this.store, input.workId), "task", input.kind, input.identity])}`
        : `task-wake:${digest([canonicalTaskId(this.store, input.workId), ownerEnvironment, input.threadId, input.runId, input.kind, input.identity])}`
    ) as `task-wake:${string}`;
    const prior = this.store.get<DurableWake>(key);
    if (prior) {
      if (
        ["timer", "prerequisite"].includes(input.kind) &&
        (prior.at !== new Date(input.at).toISOString() ||
          prior.reason !== input.reason ||
          prior.timeZone !== input.timeZone)
      )
        throw new Error("This wake identity already has different content.");
      return prior;
    }
    const gate = continuationGate(this.store, input.workId);
    const wake: DurableWake = {
      ...input,
      ...(taskOwned
        ? {
            owner: "task" as const,
            threadId: session!.threadId,
            runId: session!.activeRunId ?? "",
            sessionId: session!.id,
          }
        : {}),
      key,
      at: new Date(input.at).toISOString(),
      environmentId: ownerEnvironment!,
      projectId: projectId!,
      phase: gate ? "held" : "waiting",
      ...(gate ? { blockedReason: gate } : {}),
      recordedAt: new Date(this.clock()).toISOString(),
    };
    this.store.set(key, wake);
    return wake;
  }
  private pullRequestEvents(snapshot: ReadStore): void {
    const cards =
      this.store.get<
        {
          id: string;
          title?: string;
          state?: string;
          checks?: { failed?: number; pending?: number };
          headCommit?: string | null;
          repository?: string;
          headBranch?: string | null;
          url?: string;
          review?: string | null;
          mergeState?: string | null;
          workId?: string;
          linkedThreadId?: string;
          linkedEnvironmentId?: string;
          associations?: { workId: string; threadId: string; environmentId?: string }[];
        }[]
      >("pull-request-cards", []) ?? [];
    for (const card of cards) {
      // A review decision or a conflict is news too. Cards with neither keep their earlier identity.
      const conflict = card.mergeState === "DIRTY";
      const identity = digest(
        card.headCommit
          ? [card.id, card.headCommit, card.state, card.checks, card.review ?? null, conflict]
          : card.review || conflict
            ? [card.id, card.state, card.checks, card.review ?? null, conflict]
            : [card.id, card.state, card.checks],
      );
      const links: { workId?: string; threadId?: string; environmentId?: string }[] = [
        {
          workId: card.workId,
          threadId: card.linkedThreadId,
          environmentId: card.linkedEnvironmentId,
        },
        ...(card.associations ?? []),
      ];
      for (const link of links) {
        if (
          !link.workId ||
          !link.threadId ||
          ["done", "shipped", "superseded"].includes(lifecycleStatus(snapshot, link.workId) ?? "")
        )
          continue;
        const owner = (this.store.get<AcceptedOwner[]>(`workers:${link.workId}`, []) ?? []).find(
          (worker) =>
            worker.threadId === link.threadId &&
            worker.environmentId === this.environment() &&
            (!link.environmentId || link.environmentId === worker.environmentId),
        );
        const key =
          `task-pr-event:${digest([canonicalTaskId(this.store, link.workId), card.id])}` as const;
        const prior = this.store.get<
          | {
              identity: string;
              revision: number;
              snapshot?: {
                state?: string;
                checks?: unknown;
                review?: string | null;
                conflict: boolean;
                headCommit?: string | null;
              };
            }
          | string
        >(key);
        if ((typeof prior === "string" ? prior : prior?.identity) === identity) continue;
        const revision = (prior && typeof prior === "object" ? prior.revision : 0) + 1;
        const request = {
          workId: link.workId,
          kind: "pr-checks",
          identity: digest([identity, revision]),
          reason: conflict
            ? `Pull request ${card.id.slice(0, 180)} has merge conflicts. Inspect and resolve them within the accepted scope, run focused checks and report progress. Preserve merge approvals; do not merge or ship.`
            : `Pull request ${card.title?.slice(0, 180) || "checks"} changed. Inspect the current result and continue authorized scope.`,
          at: new Date(this.clock()).toISOString(),
          timeZone: "UTC",
        };
        if (owner) {
          if (!["completed", "failed"].includes(owner.status)) continue;
        } else {
          // A cancelled or stopped task takes no conversation wake; schedule() refuses one, and an
          // uncaught refusal here stopped the whole host on every tick.
          const work = this.store.all("work", "id=?", link.workId)[0];
          if (
            !work ||
            ["cancelled", "interrupted", "rolled_back"].includes(work.status) ||
            this.store.get(`stop:${link.workId}`)
          )
            continue;
          // The shared conversation needs an explicit task link and its exact live session.
          if (!isExplicitLink(this.store, card.id, link.workId)) continue;
          try {
            const session = this.coordinatorSession();
            if (
              link.threadId !== session.threadId ||
              (link.environmentId ?? card.linkedEnvironmentId) !== session.environmentId
            )
              continue;
          } catch {
            continue;
          }
        }
        const current = {
          state: card.state,
          checks: card.checks,
          review: card.review,
          conflict,
          headCommit: card.headCommit,
        };
        const previous = prior && typeof prior === "object" ? prior.snapshot : undefined;
        const kinds = (["checks", "review", "conflict", "state"] as TaskEventKind[]).filter(
          (kind) =>
            !previous ||
            JSON.stringify(previous[kind]) !== JSON.stringify(current[kind]) ||
            (kind === "checks" && previous.headCommit !== current.headCommit),
        );
        const afterCommit: Array<() => void> = [];
        const deferWake = (wake: () => void) => { afterCommit.push(wake); };
        this.store.transaction(() => {
          const { reactKinds } = observeTaskEvents(
            this.store,
            link.workId!,
            card.id,
            kinds,
            request.reason,
            this.clock(),
          );
          const wake = reactKinds.length
            ? this.schedule(
                owner ? { ...request, threadId: owner.threadId, runId: owner.runId } : request,
              )
            : null;
          this.store.set(key, { identity, revision, snapshot: current });
          if (wake && wake.phase !== "held" && card.repository) {
            const events = [
              ...(reactKinds.includes("checks") && (card.checks?.failed ?? 0) > 0
                ? ["ci-failed" as const]
                : []),
              ...(reactKinds.includes("review") && card.review ? ["review-changed" as const] : []),
              ...(reactKinds.includes("conflict") && conflict ? ["conflict" as const] : []),
              ...(reactKinds.includes("state") ? ["pr-state" as const] : []),
            ];
            for (const kind of events)
              this.onPullRequestEvent?.({
                id: digest([key, identity, revision, kind]),
                kind,
                repository: card.repository,
                branch: card.headBranch ?? undefined,
                taskId: canonicalTaskId(this.store, link.workId!),
                ...(owner
                  ? { project: { projectId: owner.projectId, environmentId: owner.environmentId } }
                  : {}),
                prUrl: card.url,
                data: current,
              }, deferWake);
          }
        });
        for (const wake of afterCommit) wake();
      }
    }
  }
  pump(): void {
    // This synchronous pass changes wake receipts, not task acceptance or completion.
    // Share its lifecycle read instead of loading every historical task once per PR/wake.
    const snapshot = lifecycleSnapshot(this.store);
    this.pullRequestEvents(snapshot);
    for (const row of this.store.db
      .prepare(
        "SELECT key,value FROM settings WHERE key GLOB 'task-wake:*' AND json_extract(value,'$.phase') NOT IN ('accepted','obsolete')",
      )
      .all()) {
      const wake = JSON.parse(String(row.value)) as DurableWake;
      const taskOwned = wake.owner === "task";
      if (!taskOwned && wake.environmentId !== this.environment()) continue;
      const owner = taskOwned
        ? this.store.all("work", "id=?", wake.workId)[0]
        : (this.store.get<AcceptedOwner[]>(`workers:${wake.workId}`, []) ?? []).find(
            (worker) =>
              worker.threadId === wake.threadId &&
              worker.runId === wake.runId &&
              worker.environmentId === wake.environmentId,
          );
      if (
        !owner ||
        ["done", "shipped", "superseded"].includes(lifecycleStatus(snapshot, wake.workId) ?? "")
      ) {
        this.store.set(wake.key, { ...wake, phase: "obsolete" });
        continue;
      }
      const gate = continuationGate(snapshot, wake.workId);
      if (gate) {
        if (wake.phase !== "held" || wake.blockedReason !== gate)
          this.store.set(wake.key, { ...wake, phase: "held", blockedReason: gate });
        continue;
      }
      if (wake.phase === "held") {
        wake.phase = "waiting";
        delete wake.blockedReason;
        this.store.set(wake.key, wake);
      }
      if (
        Date.parse(wake.at) > this.clock() ||
        wake.dependsOn?.some(
          (id) => !["done", "shipped"].includes(lifecycleStatus(snapshot, id) ?? ""),
        )
      )
        continue;
      // A task-owned wake waits, saved, until a verified current Tot Chat session can take it.
      let session;
      if (taskOwned)
        try {
          session = this.coordinatorSession();
        } catch {
          continue;
        }
      const inboxKey = wake.inboxKey ?? `worker-wake:scheduled-${digest(wake.key)}`;
      const inbox = this.store.get<InboxReceipt>(inboxKey);
      if (inbox) {
        const phase = ["accepted", "delivered", "observed", "coalesced"].includes(inbox.phase)
          ? "accepted"
          : inbox.phase === "historical"
            ? "obsolete"
            : "queued";
        if (
          wake.phase !== phase ||
          (inbox.phase === "retry-blocked" && wake.blockedReason !== inbox.error)
        )
          this.store.set(wake.key, {
            ...wake,
            inboxKey,
            phase,
            ...(inbox.phase === "retry-blocked"
              ? { blockedReason: inbox.error ?? "Wake delivery needs reconciliation." }
              : {}),
          });
        continue;
      }
      const event = {
        key: inboxKey,
        workId: wake.workId,
        environmentId: session?.environmentId ?? wake.environmentId,
        projectId: wake.projectId,
        threadId: session?.threadId ?? wake.threadId,
        runId: wake.runId,
        status: "activity",
        observedAt: new Date(this.clock()).toISOString(),
        wakeKey: wake.key,
        ...(session ? { taskOwned: true, sessionId: session.id, epoch: session.epoch } : {}),
        update: {
          kind: "wake",
          state: wake.identity,
          reason: wake.reason,
          wakeKind: wake.kind,
          guidance: `${
            taskOwned
              ? "Inspect this task's current state and the news below. Continue only its already-authorized unfinished scope. "
              : "Inspect this exact accepted owner and prerequisite evidence. Continue only its already-authorized unfinished scope using supported T3 controls. "
          }Preserve manual holds, stops, pending decisions, writer isolation and separate shipment/external authority. Do not launch a replacement.${
            wake.kind === "pr-checks"
              ? " A pull request observation is news, never authority to merge, ship or take any external action."
              : ""
          }`,
        },
      };
      this.store.transaction(() => {
        this.store.set(inboxKey, { ...event, event, phase: "pending" });
        this.store.set(wake.key, { ...wake, inboxKey, phase: "queued" });
      });
    }
  }
}

export type WakeFailure = "transient" | "historical" | "needs-user" | "exhausted";
export const WAKE_RETRY_CEILING_MS = 300000;
// Unknown failures retry within a saved window, then park without dropping the result.
const HISTORICAL_WAKE =
  /no longer matches its accepted source|remains historical|no live acknowledged Tot Chat ownership transfer|No exact accepted writer|retain an exact accepted owner/i;
const NEEDS_USER_WAKE =
  /Connect (?:normal )?T3|authorization expired|Reconnect in settings|different T3 environment|pairing/i;
export function classifyWakeFailure(error: unknown): WakeFailure {
  const message = error instanceof Error ? error.message : String(error);
  if (HISTORICAL_WAKE.test(message)) return "historical";
  if (NEEDS_USER_WAKE.test(message)) return "needs-user";
  return "transient";
}
export const wakeBackoffMs = (attempts: number, ceiling = WAKE_RETRY_CEILING_MS) =>
  Math.min(ceiling, 5000 * 2 ** Math.min(Math.max(attempts, 1) - 1, 12));

export function retryWake(
  store: Store,
  key: string,
  error: unknown,
  now = Date.now(),
  fingerprint?: string,
): void {
  const saved = store.get<Record<string, unknown>>(key) ?? {};
  if (saved.failure === "exhausted") return;
  const retry = retryFailure(saved, now);
  const { exhausted, ...window } = retry;
  const attempts = retry.attempts;
  const failure = classifyWakeFailure(error);
  const next = {
    ...saved,
    ...window,
    failure,
    error: error instanceof Error ? error.message : String(error),
  };
  if (failure === "historical") store.set(key, { ...next, phase: "historical" });
  else if (exhausted)
    store.set(key, {
      ...next,
      phase: "retry-blocked",
      failure: "exhausted",
      error: retryExhaustedMessage,
      nextAttemptAt: undefined,
    });
  else if (failure === "needs-user")
    store.set(key, { ...next, phase: "retry-blocked", blockedBy: fingerprint ?? null });
  else
    store.set(key, {
      ...next,
      phase: "pending",
      nextAttemptAt: new Date(now + wakeBackoffMs(attempts)).toISOString(),
    });
}

export function taskReference(store: Store, text: string): { text: string; taskId: string | null } {
  // The Act As note rides after any task reference; it is for Tot, not part of the request.
  const actAs = text.match(/\s*<tot-act-as>[^\n]{1,16000}<\/tot-act-as>\s*$/);
  if (actAs) text = text.slice(0, actAs.index).trimEnd();
  // Several attached tasks inform Tot through the message itself; none of them becomes the one
  // routed task, because a message about several tasks cannot continue a single task's owner.
  const list = text.match(/\s*<tot-task-references>([^\n]{1,64000})<\/tot-task-references>\s*$/);
  if (list) return { text: text.slice(0, list.index).trimEnd(), taskId: null };
  const suffix = text.match(/\s*<tot-task-reference>([^\n]{1,4000})<\/tot-task-reference>\s*$/);
  let selected: unknown;
  if (suffix) {
    try {
      selected = (JSON.parse(suffix[1]) as { taskId?: unknown }).taskId;
    } catch {
      selected = null;
    }
  } else
    selected = text.match(/\]\(t3-context:\/\/v1\/tot-task\/tot-task_([A-Za-z0-9-]{1,100})\)/)?.[1];
  const taskId =
    typeof selected === "string" &&
    !store.get(`task-closed:${selected}`) &&
    store.all("work", "id=?", selected).length
      ? canonicalTaskId(store, selected)
      : null;
  return { text: suffix ? text.slice(0, suffix.index).trimEnd() : text, taskId };
}

const reservations = generationCache<Reservation[]>();
export function focusedTracks(store: Pick<Store, "db" | "get" | "all">, workIds: string[]) {
  const selectedIds = new Set(workIds);
  return reservations(store, () =>
    store.db
      .prepare("SELECT value FROM settings WHERE key GLOB 'focused-scope:*'")
      .all()
      .map((row) => JSON.parse(String(row.value)) as Reservation),
  )
    .filter((track) => selectedIds.has(track.workId))
    .map((track) => {
      const receipt = store.get<Receipt>(track.receiptKey);
      const workers = store.get<AcceptedOwner[]>(`workers:${track.workId}`, []) ?? [];
      const owner = workers.find((worker) => worker.threadId === receipt?.accepted?.threadId);
      const releases = store.get<{ id: string; workId: string }[]>("release-events", []) ?? [];
      const release = releases.find((release) => release.workId === track.workId);
      const cleanup = release
        ? store.get<{ status: string; reason?: string; nextAction?: string }>(
            `shipment-cleanup:${release.id}`,
          )
        : null;
      const settlement = release
        ? store.get<{ status: string; reason?: string }>(`shipment-settlement:${release.id}`)
        : null;
      return {
        cleanupRequired: track.workspace.type !== "root",
        cleanup:
          track.workspace.type === "root"
            ? null
            : (cleanup ?? {
                status: "retained",
                reason: "Native worktree removal has not been acknowledged.",
                nextAction:
                  "Retain this checkout until exact native settlement and guarded removal are verified.",
              }),
        settlement: settlement ?? { status: "unconfirmed" },
        key: track.scope.key,
        files: track.scope.files,
        integrationOwnerWorkId: track.scope.integrationOwnerWorkId,
        dependsOn: track.scope.dependsOn,
        workspace: track.workspace,
        threadId: owner?.threadId ?? null,
        runId: owner?.runId ?? null,
        accepted: receipt?.phase === "accepted",
        status: owner?.status ?? receipt?.phase ?? "unverified",
      };
    });
}

interface ReadinessClient {
  connection(): { environmentId: string } | null;
  call(
    name: string,
    input: { threadId: string; limit?: number; runLimit?: number; maxCharsPerItem?: number },
  ): Promise<{
    thread?: {
      threadId: string;
      projectId: string;
      latestRunId?: string;
      activeRunId?: string | null;
      pendingRequestCount?: number;
      settled?: boolean;
    };
    recentRuns?: { runId: string; status: string; ordinal?: number }[];
    requestIds?: string[];
    items?: unknown[];
    nextCursor?: unknown;
  }>;
}
export async function verifyFocusedReadiness(
  store: Store,
  t3: ReadinessClient,
  workId: string,
): Promise<string> {
  const integrationOwner = canonicalTaskId(store, workId);
  const tracks = store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'focused-scope:*'")
    .all()
    .map((row) => JSON.parse(String(row.value)) as Reservation)
    .filter(
      (track) =>
        canonicalTaskId(store, track.scope.integrationOwnerWorkId) === integrationOwner &&
        store.get<Receipt>(track.receiptKey)?.phase !== "rejected",
    );
  const evidence: string[][] = [];
  for (const track of tracks) {
    const receipt = store.get<Receipt>(track.receiptKey);
    const owner = (store.get<AcceptedOwner[]>(`workers:${track.workId}`, []) ?? []).find(
      (worker) => worker.threadId === receipt?.accepted?.threadId,
    );
    if (
      receipt?.phase !== "accepted" ||
      !owner?.runId ||
      owner.environmentId !== t3.connection()?.environmentId ||
      continuationGate(store, track.workId)
    )
      throw new Error(
        "A focused track has uncertain acceptance, a manual hold or no current owner. Preserve combined release readiness.",
      );
    const page = await t3.call("t3_thread_read", {
      threadId: owner.threadId,
      limit: 1,
      runLimit: 50,
      maxCharsPerItem: 1,
    });
    const [pending, queue] = await Promise.all([
      t3.call("t3_pending_request_list", { threadId: owner.threadId }),
      t3.call("t3_queue_list", { threadId: owner.threadId, limit: 1 }),
    ]);
    if (
      page.thread?.threadId !== owner.threadId ||
      page.thread.projectId !== owner.projectId ||
      page.thread.activeRunId ||
      page.thread.pendingRequestCount !== 0 ||
      !completedShipmentRun(page, owner.runId) ||
      !Array.isArray(pending.requestIds) ||
      pending.requestIds.length ||
      !Array.isArray(queue.items) ||
      queue.items.length ||
      queue.nextCursor != null
    )
      throw new Error(
        "Every focused track must have its exact completed result and no pending input before combined shipment.",
      );
    evidence.push([
      track.receiptKey,
      owner.environmentId,
      owner.threadId,
      owner.runId,
      page.thread.latestRunId ?? owner.runId,
    ]);
  }
  return digest(evidence);
}
