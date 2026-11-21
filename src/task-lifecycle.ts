import { ownerRequestId, requestOwner, requestProgress } from "./request-owner.ts";
import { closeTask } from "./task-closeout.ts";
import { userTaskAcceptance } from "./task-acceptance.ts";
import { taskChangeCurrent } from "./task-change.ts";
import { retainDelegatedRequest, settleRequests } from "./chat/requests.ts";
import { handoffForRun } from "./worker-handoff.ts";
import type { RouteReceipt } from "./shared/routing.ts";
import { assertTaskEvidence, handoffCheckError } from "./task-evidence.ts";
import type { TaskCheckVerifier } from "./task-checks.ts";
import {
  closeoutSubjects,
  closeoutAttempt,
  environmentClient,
  verifiedCloseoutDelivery,
} from "./shipment-closeout.ts";
import { retainTaskIdentity } from "./task-identity.ts";
import { createHash } from "node:crypto";
import { workById } from "./coordinator-source.ts";
import type { Store, ReadStore } from "./store.ts";
import type { T3 } from "./t3.ts";
import type { WorkRow, Tables } from "./shared/records.ts";
import type { Settings } from "./shared/settings.ts";
import type {
  WorkerReport,
  TerminalProof,
  LifecycleAuthority,
  ResumeAuthorization,
  TaskReviewReceipt,
  LifecycleCommandReceipt,
  LifecycleReceipt,
  LifecycleResult,
  BackgroundLifecycleReceipt,
} from "./shared/task-records.ts";
import { isRecord, errorMessage } from "./shared/json.ts";
import type { SQLInputValue } from "node:sqlite";
import type { TotToolArguments } from "./shared/tool-contracts.ts";
import type { ChatProjection } from "./chat/contracts.ts";
import type { AutonomousCoordination } from "./autonomous-coordination.ts";
type LifecycleRead = ReadStore & {
  lifecycleReports?: WorkerReport[];
  lifecycleHandoffs?: WorkerReport[];
  lifecycleRows?: Map<string, WorkRow[]>;
};
type TaskOutcome = Partial<Settings[`provider-outcome:${string}`]> & { status: string };

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const stamp = () => new Date().toISOString();
const terminal = new Set(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);
const commandIdentity = (
  input: TotToolArguments["tot_lifecycle"],
  authority: LifecycleAuthority,
) => {
  if (
    !/^[a-zA-Z0-9_-]{1,100}$/.test(input.requestId ?? "") ||
    typeof input.reason !== "string" ||
    !input.reason.trim() ||
    input.reason.length > 3000
  )
    throw new Error(
      "Provide a stable request id and bounded evidence explaining this lifecycle change.",
    );
  return {
    fingerprint: hash([input, authority]),
    key: `task-lifecycle-command:${input.requestId}` as const,
  };
};
const root = (store: LifecycleRead, id: string) => ownerRequestId(store, id);
export const taskRows = (store: LifecycleRead, id: string) => {
  const taskId = root(store, id);
  if (store.lifecycleRows) return store.lifecycleRows.get(taskId) ?? [];
  // A live store groups every task once per task revision; scanning all work per call made
  // request recovery quadratic in the size of the history.
  if ("taskReadRevision" in store || "readRevision" in store)
    return lifecycleSnapshot(store as ReadStore).lifecycleRows?.get(taskId) ?? [];
  return store.all("work").filter((work) => root(store, work.id) === taskId);
};
const workersOf = (store: LifecycleRead, rows: WorkRow[]) => [
  ...new Map(
    rows
      .flatMap((row) => store.get(`workers:${row.id}`, []))
      .map((worker) => [`${worker.environmentId}:${worker.threadId}`, worker]),
  ).values(),
];
const bindings = (store: LifecycleRead, rows: WorkRow[]) =>
  (store.get("ordered-work")?.items ?? []).filter(
    (item) => rows.some((row) => row.id === item.workId) && item.gate !== "cancelled",
  );
const held = (store: LifecycleRead, rows: WorkRow[]) =>
  rows.some((row) => store.get(`stop:${row.id}`)) ||
  bindings(store, rows).some((item: { gate: string }) =>
    ["deferred", "stopped", "check"].includes(item.gate),
  );
export function taskOutcome(store: LifecycleRead, row: WorkRow) {
  const saved: TaskOutcome | null | undefined =
    store.get(`provider-outcome:${row.id}`) ??
    store
      .get("queue", [])
      .find((entry) => entry.workId === row.id && entry.completion === "assessed_outcome");
  const identity = hash(
    store
      .get(`workers:${row.id}`, [])
      .map((worker) => [worker.environmentId, worker.threadId, worker.runId]),
  );
  return saved?.workersBasis && saved.workersBasis !== identity ? null : saved;
}
const outcome = taskOutcome;
const readReports = (store: LifecycleRead) =>
  store.db
    .prepare(
      "SELECT key,value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.status') IS NOT NULL",
    )
    .all()
    .map((row) => {
      const report = JSON.parse(String(row.value)) as WorkerReport;
      return { ...report, key: report.key ?? String(row.key) };
    });
// Handoffs never carry a report status, so they sit outside reportsOf. One the coordinator has not
// yet taken (still waiting to be sent, or blocked) is unfinished hand-over, not a finished task.
const readHandoffs = (store: LifecycleRead) =>
  store.db
    .prepare(
      "SELECT value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.phase')='pending' AND json_extract(value,'$.event.update.kind')='worker-handoff'",
    )
    .all()
    .map((row) => JSON.parse(String(row.value)) as WorkerReport);
const untakenHandoff = (store: LifecycleRead, rows: WorkRow[]) =>
  (store.lifecycleHandoffs ?? readHandoffs(store)).some(
    (report) =>
      rows.some((row) => row.id === report.event.workId) &&
      ["pending", "dispatching", "retry-blocked", "uncertain"].includes(
        String(store.get<{ phase?: string }>(report.key)?.phase),
      ),
  );
const reportsOf = (store: LifecycleRead, rows: WorkRow[]) =>
  (store.lifecycleReports ?? readReports(store))
    .filter(
      (report) =>
        rows.some((row) => row.id === report.event?.workId) && report.phase !== "dismissed",
    )
    .sort((a, b) =>
      String(b.deliveredAt ?? b.preparedAt ?? "").localeCompare(
        String(a.deliveredAt ?? a.preparedAt ?? ""),
      ),
    );

const snapshots = new WeakMap<ReadStore, { revision: number; value: LifecycleRead }>();

// Keep one task generation per live store. Task changes inside a transaction invalidate it;
// transport cursors do not. Plain ReadStore adapters without a revision stay uncached.
export function lifecycleSnapshot(store: ReadStore): LifecycleRead {
  const revisions = store as ReadStore & { taskReadRevision?: number; readRevision?: number };
  const revision = revisions.taskReadRevision ?? revisions.readRevision;
  const previous = snapshots.get(store);
  if (revision !== undefined && previous?.revision === revision) return previous.value;
  const values = new Map<string, unknown>(),
    rows = store.all("work", "1 ORDER BY created_at ASC");
  const get = ((key: string, fallback: unknown = null) => {
    if (!values.has(key)) values.set(key, store.get<unknown>(key));
    return values.get(key) ?? fallback;
  }) as Store["get"];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const queries = new Map<string, WorkRow[]>();
  const lifecycleRows = new Map<string, WorkRow[]>();
  for (const row of rows) {
    const taskId = ownerRequestId({ get }, row.id);
    const group = lifecycleRows.get(taskId) ?? [];
    group.push(row);
    lifecycleRows.set(taskId, group);
  }
  const snapshot: LifecycleRead = {
    db: store.db,
    lifecycleReports: readReports(store),
    lifecycleHandoffs: readHandoffs(store),
    lifecycleRows,
    get,
    all<K extends keyof Tables>(table: K, where = "1", ...args: SQLInputValue[]): Tables[K][] {
      if (table === "work" && where === "id=?" && args.length === 1) {
        const row = byId.get(String(args[0]));
        return (row ? [row] : []) as Tables[K][];
      }
      if (table === "work" && where === "run_id=?" && args.length === 1) {
        const key = String(args[0]);
        if (!queries.has(key))
          queries.set(
            key,
            rows.filter((row) => row.run_id === args[0]),
          );
        return queries.get(key)! as Tables[K][];
      }
      return table === "work" &&
        ["1", "1 ORDER BY created_at ASC", "1=1 ORDER BY created_at ASC"].includes(where) &&
        !args.length
        ? (rows as Tables[K][])
        : store.all(table, where, ...args);
    },
  };
  if (revision !== undefined) snapshots.set(store, { revision, value: snapshot });
  return snapshot;
}

// Receipts supplement execution history. A new run, assessment, part or gate reopens its scope.
function basis(store: LifecycleRead, id: string) {
  const rows = taskRows(store, id),
    report = reportsOf(store, rows)[0];
  return hash([
    rows.map((row) => [
      row.id,
      store.get(`stop:${row.id}`),
      store.get(`workers:${row.id}`, []),
      outcome(store, row),
    ]),
    requestProgress(store, root(store, id)),
    bindings(store, rows).map((item) => [item.id, item.gate, item.completion]),
    report && [report.key, report.status],
    taskCleanups(store, id),
    store.get(`task-review:${root(store, id)}`),
    store
      .get("release-coverages", [])
      .filter((entry) => rows.some((row) => root(store, row.id) === entry.workId)),
  ]);
}
export function taskLifecycle(store: LifecycleRead, id: string) {
  const accepted = userTaskAcceptance(store, root(store, id));
  if (accepted)
    return {
      workId: accepted.taskId,
      basis: accepted.scopeBasis,
      reason: accepted.reason,
      recordedAt: accepted.recordedAt,
      status: "done",
      completion: "user-acceptance",
      releaseIds: [],
      results: [],
      authority: {
        kind: accepted.source,
        workId: accepted.sourceWorkId ?? undefined,
        evidence: accepted.evidence,
      },
    } satisfies LifecycleReceipt;
  const receipt = store.get(`task-lifecycle:${root(store, id)}`);
  if (!receipt || receipt.basis !== basis(store, id)) return null;
  if (
    receipt.workerDeliveryId &&
    receipt.workerDeliveryId !== workerDelivery(store, root(store, id))
  )
    return null;
  return receipt;
}
export function taskResumeAuthorization(store: LifecycleRead, id: string) {
  const authorization =
    store.get(`task-resume-authorization:${root(store, id)}`) ??
    store.get(`task-budget-wait:${root(store, id)}`);
  return authorization &&
    workersOf(store, taskRows(store, id)).some(
      (worker) =>
        worker.threadId === authorization.threadId &&
        worker.runId === authorization.runId &&
        worker.status === "failed",
    )
    ? authorization
    : null;
}
export function taskReview(store: LifecycleRead, id: string) {
  const rows = taskRows(store, id),
    recorded = store.get(`task-review:${root(store, id)}`);
  if (recorded?.workersBasis === hash(workersOf(store, rows)))
    return recorded.status === "required" ? recorded : null;
  return (
    rows
      .map((row) => outcome(store, row))
      .filter((value): value is TaskOutcome => value != null)
      .sort((a, b) => String(b.assessedAt ?? "").localeCompare(String(a.assessedAt ?? "")))[0]
      ?.review ?? null
  );
}
export function verifiedShipments(store: LifecycleRead, rows: WorkRow[]) {
  return store.get("release-events", []).flatMap((release) => {
    const source = store.get(`release-source:${release.id}`);
    const workers = [
      ...new Map(
        workersOf(store, rows).map((worker) => [
          `${worker.environmentId}:${worker.threadId}`,
          worker,
        ]),
      ).values(),
    ];
    const coverage = store
      .get("release-coverages", [])
      .filter(
        (entry) =>
          entry.releaseId === release.id &&
          rows.some((row) => root(store, row.id) === entry.workId) &&
          entry.verification === "accepted_result_and_shipped_commit_ancestry",
      );
    const direct = rows.some((row) => row.id === release.workId);
    const accepted =
      release.status === "shipped" &&
      (direct || coverage.length) &&
      source?.verification === "github_default_branch_and_package_version" &&
      store
        .all("work")
        .some((work) =>
          store
            .get(`workers:${work.id}`, [])
            .some(
              (worker) =>
                worker.environmentId === source.environmentId &&
                worker.threadId === source.threadId &&
                worker.runId === source.runId &&
                worker.projectId === release.projectId,
            ),
        );
    const full = workers.every(
      (worker) =>
        source &&
        worker.projectId === release.projectId &&
        worker.environmentId === source.environmentId &&
        ((direct && worker.threadId === source.threadId && worker.runId === source.runId) ||
          coverage.some(
            (entry) =>
              entry.threadId === worker.threadId &&
              entry.runId === worker.runId &&
              entry.environmentId === worker.environmentId,
          )),
    );
    return accepted ? [{ ...release, partial: !full }] : [];
  });
}
export function taskCleanups(store: LifecycleRead, id: string) {
  return (
    closeoutSubjects(store)
      // Closeout tracking starts when a delivery attempt or an explicit cleanup is registered.
      // Retained releases from before that contract must not acquire a new obligation on restart.
      .filter(
        (release) =>
          closeoutAttempt(store, release.id) ||
          store.get(`shipment-cleanup:${release.id}`) ||
          store.get(`task-cleanup-owner:${release.id}`),
      )
      .filter(
        (release) =>
          root(store, store.get(`task-cleanup-owner:${release.id}`)?.workId ?? release.workId) ===
          root(store, id),
      )
      .map((release) => {
        const cleanup = store.get(`shipment-cleanup:${release.id}`);
        const attempt = closeoutAttempt(store, release.id);
        const remaining: string[] = [];
        if (attempt && !verifiedCloseoutDelivery(store, release.id))
          remaining.push(`Delivery recording: ${attempt.error ?? "verification pending"}`);
        if (
          !cleanup ||
          (cleanup.required &&
            (cleanup.status !== "completed" || !cleanup.inventoryComplete || !cleanup.checkedAt))
        )
          remaining.push(cleanup?.reason ?? "Cleanup inventory pending.");
        if (attempt && store.get(`shipment-settlement:${release.id}`)?.status !== "settled")
          remaining.push(
            `Thread settlement: ${store.get(`shipment-settlement:${release.id}`)?.reason ?? "pending"}`,
          );
        return {
          ...cleanup,
          releaseId: release.id,
          required: !!remaining.length,
          status: remaining.length ? "blocked" : "completed",
          reason: remaining.join(" "),
          nextAction: remaining.length
            ? `Reconcile ${release.id} with tot_cleanup; finish each remaining closeout check independently.`
            : "",
        };
      })
      .filter((receipt) => receipt.required)
  );
}
function openParts(store: LifecycleRead, id: string) {
  return requestProgress(store, root(store, id))
    ?.parts?.some((part: { state: string }) => part.state !== "done");
}
/** An accepted worker can deliver directly, without waiting for a second assessment turn. */
function workerDelivery(store: LifecycleRead, id: string): string | null {
  const rows = taskRows(store, id);
  const delivered: string[] = [];
  for (const worker of workersOf(store, rows)) {
    if (
      worker.status !== "completed" ||
      !worker.environmentId ||
      !worker.runId ||
      store.get(`stopped-run:${worker.runId}`)
    )
      return null;
    const owner = rows.find((row) =>
      store
        .get(`workers:${row.id}`, [])
        .some(
          (saved) =>
            saved.threadId === worker.threadId &&
            saved.environmentId === worker.environmentId &&
            saved.runId === worker.runId,
        ),
    );
    if (!owner) return null;
    const ref = {
      environmentId: worker.environmentId,
      threadId: worker.threadId,
      runId: worker.runId,
    };
    const handoff =
      handoffForRun(store, { ...ref, workId: id }) ??
      handoffForRun(store, { ...ref, workId: owner.id });
    if (!handoff || handoff.handoff.unfinished.length) return null;
    const assessment = outcome(store, owner);
    if (
      assessment &&
      assessment.status !== "completed" &&
      !(
        assessment.status === "blocked" &&
        assessment.assessedAt &&
        handoff.savedAt > assessment.assessedAt
      )
    )
      return null;
    const route = worker.routingReceipt && store.get<RouteReceipt>(worker.routingReceipt);
    if (
      !route ||
      route.phase !== "accepted" ||
      route.environmentId !== ref.environmentId ||
      route.projectId !== worker.projectId ||
      route.accepted?.threadId !== ref.threadId ||
      !route.contract
    )
      return null;
    if (handoffCheckError(store, route.contract.requiredEvidence, handoff, owner.id)) return null;
    delivered.push(handoff.receiptId);
  }
  return delivered.length ? hash(delivered) : null;
}
function completionBlocker(store: LifecycleRead, id: string, deliveryVerified = false) {
  const rows = taskRows(store, id);
  const workers = workersOf(store, rows);
  if (!workers.length) return "This task has no accepted worker.";
  if (held(store, rows)) return "The task is on hold or waiting for a user decision.";
  const review = taskReview(store, id);
  if (review) return `The task is waiting for review: ${review.needs}`;
  if (openParts(store, id))
    return "The goal still has unfinished parts. Reconcile those parts against the delivered work.";
  const cleanup = taskCleanups(store, id)[0];
  if (cleanup) return cleanup.reason || "Shipment cleanup is unfinished.";
  if (untakenHandoff(store, rows)) return "A worker handoff is waiting for the coordinator.";
  const unfinished = workers.find((worker) => worker.status !== "completed");
  if (unfinished) return `The accepted worker ${unfinished.threadId} is ${unfinished.status}.`;
  if (
    !deliveryVerified &&
    workers.some(
      (worker) =>
        !rows.some(
          (row) =>
            outcome(store, row)?.status === "completed" &&
            store
              .get(`workers:${row.id}`, [])
              .some(
                (saved) =>
                  saved.environmentId === worker.environmentId &&
                  saved.threadId === worker.threadId &&
                  saved.runId === worker.runId,
              ),
        ),
    )
  )
    return "The worker finished, but its requested outcome still needs assessment. Inspect the handoff and record the result.";
  if (
    store
      .get("pending-input-records", [])
      .some(
        (input) =>
          ["pending", "unverified"].includes(input.status) &&
          workers.some(
            (worker) =>
              worker.environmentId === input.environmentId && worker.threadId === input.threadId,
          ),
      )
  )
    return "The worker has a pending input or approval.";
  return null;
}

export class TaskLifecycle {
  private reconciling = false;
  private closed = false;
  checkVerifier?: TaskCheckVerifier;
  store: Store;
  t3: T3;
  unsubscribe?: () => void;
  timer: ReturnType<typeof setTimeout> | null = null;
  /** Reads a thread's native controls from the T3 environment that owns it. */
  readControls?: (
    threadId: string,
    environmentId?: string,
  ) => Promise<{
    thread: Pick<
      ChatProjection["thread"],
      "id" | "projectId" | "providerInstanceId" | "limitRecovery"
    >;
    runs: Pick<ChatProjection["runs"][number], "id" | "status" | "ordinal">[];
    turnItems: { runId?: string | null; type: string; failure?: unknown }[];
  }>;
  autonomy?: AutonomousCoordination;

  constructor(store: Store, t3: T3) {
    this.store = store;
    this.t3 = t3;
  }
  start() {
    // Work accepted with a request owner keeps its identity on that record and its native thread.
    for (const row of this.store.all("work")) {
      const id = root(this.store, row.id);
      if (!requestOwner(this.store, id)) retainTaskIdentity(this.store, id);
    }
    this.unsubscribe = this.store.subscribe((table, key) => {
      if (
        table === "work" ||
        /^(workers:|provider-outcome:|worker-handoff-run:|check-verification:|pull-request-cards$|worker-report:|goal:|request-progress:|work-goal:|request-owner:|stop:|ordered-work$|release-events$|shipment-closeouts$|shipment-settlement:|release-source:|release-coverages$|task-review:|task-cleanup-owner:|shipment-cleanup:|pending-input)/.test(
          key ?? "",
        )
      )
        this.schedule();
    });
    this.refresh();
  }
  schedule() {
    if (!this.timer)
      this.timer = setTimeout(() => {
        this.timer = null;
        this.refresh();
      }, 20);
  }
  close() {
    this.closed = true;
    this.unsubscribe?.();
    if (this.timer) clearTimeout(this.timer);
  }
  refresh() {
    const store = lifecycleSnapshot(this.store);
    for (const id of new Set(
      store
        .all("work")
        .filter((work) => store.get(`workers:${work.id}`, []).length)
        .map((work) => root(store, work.id)),
    )) {
      if (taskLifecycle(store, id)) continue;
      const direct = workerDelivery(store, id);
      if (completionBlocker(store, id, !!direct)) continue;
      const rows = taskRows(store, id),
        releases = verifiedShipments(store, rows).filter((release) => !release.partial),
        report = reportsOf(store, rows)[0];
      const assessed = workersOf(store, rows).every((worker) =>
        rows.some(
          (row) =>
            outcome(store, row)?.runtimeAssessment === 2 &&
            store
              .get(`workers:${row.id}`, [])
              .some(
                (saved) =>
                  saved.environmentId === worker.environmentId &&
                  saved.threadId === worker.threadId &&
                  saved.runId === worker.runId,
              ),
        ),
      );
      const required =
        rows.some((row) => store.get(`release-required:${row.id}`)) ||
        bindings(store, rows).some(
          (item: { completion: string }) => item.completion === "shipment",
        );
      if (
        (required && !releases.length) ||
        (!releases.length &&
          !assessed &&
          !direct &&
          !(report?.phase === "delivered" && report.status === "completed"))
      )
        continue;
      this.store.set(`task-lifecycle:${id}`, {
        workId: id,
        status: releases.length ? "shipped" : "done",
        completion: "delivery",
        basis: basis(store, id),
        releaseIds: releases.map((release) => release.id),
        reportKey: report?.key ?? null,
        ...(direct ? { workerDeliveryId: direct } : {}),
        reason: releases.length
          ? "Verified shipment of the assessed scope."
          : direct
            ? "The worker delivered the requested scope with no remaining work."
            : assessed
              ? "Routine delivery assessed with no unresolved user or device check. Report delivery is tracked separately."
              : "Assessed scope has a visibly delivered completion report.",
        recordedAt: stamp(),
        source: direct ? "worker-delivery" : "default-reconciliation",
      });
    }
  }
  async verify(
    id: string,
    results: TerminalProof[] = [],
    successful = false,
    receiving = false,
    cleanup = false,
    retainedCompletion = false,
  ) {
    if (retainedCompletion && !successful)
      throw new Error("Retained reconciliation only verifies successful completion.");
    const change = taskChangeCurrent(this.store, id);
    if (
      successful &&
      this.store.get(`task-change:${id}`) &&
      !change &&
      !this.store.get(`provider-outcome:${id}`)
    )
      throw new Error(
        "The bounded change no longer has current authorization; preserve its pause, stops and decisions.",
      );
    const rows = change ? this.store.all("work", "id=?", id) : taskRows(this.store, id),
      workers = workersOf(this.store, rows);
    const before = basis(this.store, id);
    if (!workers.length) throw new Error("Select an accepted task owner.");
    if (successful && held(this.store, rows) && !change)
      throw new Error("Retain task holds and stops.");
    const current = [
      ...new Map(
        workers.map((worker) => [`${worker.environmentId}:${worker.threadId}`, worker]),
      ).values(),
    ];
    const checked = [];
    if (results.some((proof) => !workers.some((worker) => worker.threadId === proof.threadId)))
      throw new Error("Supply only exact accepted terminal results.");
    // Each accepted worker is read through the computer that ran it, which may not be this host's T3.
    const clientOf = (worker: (typeof current)[number]) => {
      const client = environmentClient(this.t3, worker.environmentId);
      if (!client) throw new Error("The accepted worker environment changed.");
      return client;
    };
    for (const worker of current) {
      const client = clientOf(worker);
      if (this.store.get(`stopped-run:${worker.runId}`))
        throw new Error("The accepted worker environment changed.");
      const page = await client.call("t3_thread_read", {
        threadId: worker.threadId,
        limit: 1,
        runLimit: 50,
        maxCharsPerItem: 1,
      });
      const run = page.recentRuns?.find((run) => run.runId === worker.runId);
      const active = ["preparing", "queued", "starting", "running", "waiting"];
      // A receiving owner may have continued past its recorded run; its newest run must still be known and settled or working.
      const latest =
        receiving || cleanup || retainedCompletion
          ? page.recentRuns?.find((candidate) => candidate.runId === page.thread?.latestRunId)
          : run;
      if (
        page.thread?.threadId !== worker.threadId ||
        page.thread.projectId !== worker.projectId ||
        (!receiving && page.thread.activeRunId) ||
        (!receiving &&
          !cleanup &&
          !retainedCompletion &&
          page.thread.latestRunId !== worker.runId) ||
        page.thread.pendingRequestCount !== 0 ||
        !run ||
        !latest ||
        !(terminal.has(run.status) || (receiving && active.includes(run.status))) ||
        !(terminal.has(latest.status) || (receiving && active.includes(latest.status))) ||
        (successful && run.status !== "completed")
      )
        throw new Error(
          "The exact accepted owner is active, changed, pending input or lacks the required terminal result.",
        );
      const advancedCleanup = (cleanup || retainedCompletion) && latest.runId !== run.runId;
      if (
        advancedCleanup &&
        (run.status !== "completed" ||
          latest.status !== "completed" ||
          !Number.isSafeInteger(run.ordinal) ||
          !Number.isSafeInteger(latest.ordinal) ||
          latest.ordinal <= run.ordinal ||
          !results.some(
            (proof) =>
              proof.threadId === worker.threadId && proof.runId === latest.runId && proof.itemId,
          ))
      )
        throw new Error(
          "Reconciliation needs exact inspected latest completed owner evidence and known original acceptance.",
        );
      if (
        retainedCompletion &&
        !results.some(
          (proof) =>
            proof.threadId === worker.threadId && proof.runId === run.runId && proof.itemId,
        )
      )
        throw new Error("Retained completion needs the exact original accepted completed result.");
      const [pending, queued] = await Promise.all([
        client.call("t3_pending_request_list", { threadId: worker.threadId }),
        client.call("t3_queue_list", { threadId: worker.threadId, limit: 1 }),
      ]);
      if (
        !Array.isArray(pending.requestIds) ||
        pending.requestIds.length ||
        !Array.isArray(queued.items) ||
        queued.items.length ||
        queued.nextCursor != null
      )
        throw new Error("Pending input or queued work must remain with its existing owner.");
      const proofs = results.filter(
        (result) =>
          result.threadId === worker.threadId &&
          (result.runId === worker.runId || (advancedCleanup && result.runId === latest.runId)),
      );
      const acceptedProofs = new Set(proofs);
      if (
        retainedCompletion &&
        results.some((proof) => proof.threadId === worker.threadId && !acceptedProofs.has(proof))
      )
        throw new Error("Supply only original accepted and inspected latest terminal results.");
      if (results.length && !proofs.length)
        throw new Error("Supply each accepted terminal result.");
      for (const proof of proofs) {
        if (!proof.itemId && !successful && run.status !== "completed") {
          checked.push({ ...proof, status: run.status, terminalRunVerified: true });
          continue;
        }
        // Evidence reads feed shared task verification and stop on the first invalid or unavailable proof.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        const result = await client.call("t3_thread_read", {
          threadId: worker.threadId,
          itemId: proof.itemId,
          limit: 1,
          runLimit: 50,
          maxCharsPerItem: 24000,
        });
        const item = result.items?.find(
          (item) =>
            item.itemId === proof.itemId &&
            item.runId === proof.runId &&
            item.sourceThreadId === worker.threadId &&
            item.visibility === "local" &&
            item.createdBy === "agent" &&
            ["message", "assistant_message"].includes(item.type),
        );
        if (
          result.thread?.threadId !== worker.threadId ||
          result.thread.projectId !== worker.projectId ||
          result.thread.activeRunId ||
          result.thread.latestRunId !== (advancedCleanup ? latest.runId : worker.runId) ||
          result.thread.pendingRequestCount !== 0 ||
          !result.recentRuns?.some(
            (candidate) =>
              candidate.runId === proof.runId &&
              candidate.status === (proof.runId === run.runId ? run.status : latest.status),
          ) ||
          !item?.text?.trim() ||
          item.textTruncated ||
          item.nextTextOffset != null
        )
          throw new Error("Read a complete exact accepted terminal result first.");
        checked.push({ ...proof, textHash: hash(item.text), status: run.status });
      }
    }
    if (
      current.some(
        (worker) => clientOf(worker).connection()?.environmentId !== worker.environmentId,
      ) ||
      basis(this.store, id) !== before ||
      (change && !taskChangeCurrent(this.store, id)) ||
      this.store
        .get("pending-input-records", [])
        .some(
          (input) =>
            ["pending", "unverified"].includes(input.status) &&
            workers.some(
              (worker) =>
                worker.environmentId === input.environmentId && worker.threadId === input.threadId,
            ),
        )
    )
      throw new Error("The connection or pending decisions changed.");
    if (successful && !cleanup) {
      await this.checkVerifier?.verifyTask(
        id,
        current.map((worker) => ({ threadId: worker.threadId, runId: worker.runId! })),
      );
      if (basis(this.store, id) !== before)
        throw new Error("The task changed during check verification.");
      assertTaskEvidence(
        this.store,
        id,
        current.map((worker) => ({ threadId: worker.threadId, runId: worker.runId! })),
      );
    }
    return checked;
  }
  enqueueCompletion(input: TotToolArguments["tot_lifecycle"], authority: LifecycleAuthority) {
    if (input.action !== "complete")
      throw new Error("Only completion verification runs in the background.");
    const { fingerprint, key } = commandIdentity(input, authority);
    const prior = this.store.get(key);
    if (prior && prior.fingerprint !== fingerprint)
      throw new Error("This lifecycle request id has different content.");
    if (!prior) {
      this.assertBackgroundAuthority(authority);
      const count = this.store.db
        .prepare(
          "SELECT count(*) AS n FROM settings WHERE key GLOB 'task-lifecycle-command:*' AND json_extract(value,'$.receipt.status') IN ('queued','running')",
        )
        .get()!.n;
      if (Number(count) >= 20)
        throw new Error("Background reconciliation is full. Retain this request for later.");
      const id = root(this.store, input.workId);
      if (!workById(this.store, id) || !workersOf(this.store, taskRows(this.store, id)).length)
        throw new Error("Choose a verified original task owner.");
      // Holds never resume on their own, so report them now instead of queuing a certain refusal.
      if (held(this.store, taskRows(this.store, id)))
        throw new Error("Explicit holds, stops and user checks must remain unfinished.");
      const receipt: BackgroundLifecycleReceipt = {
        status: "queued",
        requestId: input.requestId,
        workId: id,
        input: structuredClone(input),
        authority: structuredClone(authority),
        basis: basis(this.store, id),
        recordedAt: stamp(),
        reason: "Completion verification is queued. The task remains unfinished.",
      };
      this.store.set(key, { fingerprint, receipt });
      const source = this.store.get(`work-source:${authority.workId}`);
      const session = source?.sessionId && this.store.get(`chat-session:${source.sessionId}`);
      if (session) retainDelegatedRequest(this.store, session, authority.workId!);
    }
    const receipt = this.store.get(key)!.receipt;
    return {
      requestId: input.requestId,
      workId: receipt.workId,
      status: receipt.status,
      reason: "reason" in receipt ? receipt.reason : undefined,
    };
  }
  private assertBackgroundAuthority(authority: LifecycleAuthority) {
    const work = authority.workId && workById(this.store, authority.workId);
    const source = authority.workId && this.store.get(`work-source:${authority.workId}`);
    const input = authority.workId && this.store.get(`provider-input:${authority.workId}`);
    if (
      this.closed ||
      !work ||
      !source ||
      source.backend !== "tot-t3" ||
      hash(source) !== hash(authority.source) ||
      !input ||
      input.kind !== "user" ||
      !input.nativeClient ||
      !["accepted", "terminal"].includes(input.phase ?? "") ||
      input.runId !== source.runId ||
      input.messageId !== source.messageId ||
      this.store.get(`work-kind:${work.id}`)?.endsWith("control") ||
      !authority.evidence?.trim() ||
      !work.request.includes(authority.evidence) ||
      this.store.get(`stop:${work.id}`) ||
      (source.runId && this.store.get(`stopped-run:${source.runId}`))
    )
      throw new Error(
        "The original genuine user authority changed or stopped. Preserve the task and its gates.",
      );
  }
  async reconcileCommands() {
    if (this.reconciling || this.closed) return;
    this.reconciling = true;
    try {
      const row = this.store.db
        .prepare(
          "SELECT key,value FROM settings WHERE key GLOB 'task-lifecycle-command:*' AND json_extract(value,'$.receipt.input') IS NOT NULL AND json_extract(value,'$.receipt.status') IN ('queued','running') ORDER BY rowid LIMIT 1",
        )
        .get();
      if (!row) return;
      const key = String(row.key) as `task-lifecycle-command:${string}`;
      const saved = this.store.get(key)!;
      const receipt = saved.receipt as BackgroundLifecycleReceipt;
      try {
        // Completion verifies evidence and commits the result and receipt atomically.
        // A restart during verification can repeat those reads under the original guards.
        this.assertBackgroundAuthority(receipt.authority);
        if (basis(this.store, receipt.workId) !== receipt.basis)
          throw new Error("The original task owner, scope or gates changed before reconciliation.");
        this.store.set(key, { ...saved, receipt: { ...receipt, status: "running" } });
        await this.executeCommand(receipt.input, receipt.authority, saved.fingerprint, key, () =>
          this.assertBackgroundAuthority(receipt.authority),
        );
      } catch (error) {
        if (!this.closed)
          this.store.set(key, {
            ...saved,
            receipt: { ...receipt, status: "blocked", reason: errorMessage(error) },
          });
      }
      if (!this.closed) {
        const source = this.store.get(`work-source:${receipt.authority.workId}`);
        const session = source?.sessionId && this.store.get(`chat-session:${source.sessionId}`);
        const request = this.store.get(`chat-retained-request:${receipt.authority.workId}`);
        if (
          session &&
          source?.runId &&
          request?.status === "pending" &&
          this.store.get(`chat-run:${session.id}:${source.runId}`)?.status === "completed"
        ) {
          const reviewKey = `chat-request-review:${session.id}:${source.runId}` as const;
          const previous = this.store.get(reviewKey);
          settleRequests(this.store, session, source.runId, "completed");
          if (previous?.phase === "sent")
            this.store.set(reviewKey, {
              ...previous,
              workIds: [request.workId],
              phase: "pending",
              revision: (previous.revision ?? 0) + 1,
            });
        }
        this.store.changed("work", receipt.workId);
      }
    } finally {
      this.reconciling = false;
    }
  }
  async command(
    input: TotToolArguments["tot_lifecycle"],
    authority: LifecycleAuthority = { kind: "host-user" },
  ): Promise<LifecycleCommandReceipt> {
    const { store } = this;
    const { fingerprint, key } = commandIdentity(input, authority),
      prior = store.get(key);
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        throw new Error("This lifecycle request id has different content.");
      return prior.receipt;
    }
    return this.executeCommand(input, authority, fingerprint, key);
  }
  private async executeCommand(
    input: TotToolArguments["tot_lifecycle"],
    authority: LifecycleAuthority,
    fingerprint: string,
    key: `task-lifecycle-command:${string}`,
    assertAuthority = () => {},
  ): Promise<LifecycleCommandReceipt> {
    const { store } = this;
    const id = root(store, input.workId),
      rows = taskRows(store, id);
    if (!workById(store, id) || (input.action !== "close-out" && !workersOf(store, rows).length))
      throw new Error("Choose a verified original task owner.");
    if (input.action === "close-out") {
      return closeTask(
        store,
        id,
        rows,
        input.requestId,
        (receipt) => store.set(key, { fingerprint, receipt }),
        authority.workId,
      );
    }
    const before = basis(store, id);
    if (input.action === "require-review") {
      if (
        !Array.isArray(input.results) ||
        !input.results.length ||
        !input.review ||
        !["device", "decision", "user-test"].includes(input.review.kind) ||
        typeof input.review.needs !== "string" ||
        !input.review.needs.trim() ||
        input.review.needs.length > 1000 ||
        (input.review.recommendation !== undefined &&
          (typeof input.review.recommendation !== "string" ||
            input.review.recommendation.length > 1000))
      )
        throw new Error(
          "An unresolved review needs an exact result and specific device check, decision or user test.",
        );
      const results = await this.verify(id, input.results, true);
      if (basis(store, id) !== before)
        throw new Error("The task changed during review verification.");
      const receipt: TaskReviewReceipt = {
        ...input.review,
        status: "required",
        workId: id,
        workersBasis: hash(workersOf(store, rows)),
        reason: input.reason,
        results,
        authority,
        recordedAt: stamp(),
      };
      store.transaction(() => {
        store.set(`task-review:${id}`, receipt);
        store.set(key, { fingerprint, receipt });
      });
      return receipt;
    }
    if (input.action === "authorize-resume") {
      await this.verify(id);
      const worker = workersOf(store, rows).find(
        (worker) => worker.threadId === input.threadId && worker.runId === input.runId,
      );
      if (
        !worker ||
        rows.some((row) => store.get(`stop:${row.id}`)) ||
        !bindings(store, rows).some((item: { gate: string }) =>
          ["deferred", "continue"].includes(item.gate),
        ) ||
        !this.readControls
      )
        throw new Error(
          "Retain the exact authorized owner and read its native usage-limit state first.",
        );
      const projection = await this.readControls(worker.threadId, worker.environmentId),
        { thread } = projection;
      const latest = projection.runs
        ?.slice()
        .sort((a: { ordinal: number }, b: { ordinal: number }) => b.ordinal - a.ordinal)[0];
      const failure = projection.turnItems
        ?.filter((item) => item.runId === worker.runId && item.type === "error")
        .at(-1)?.failure;
      if (
        thread?.id !== worker.threadId ||
        thread.projectId !== worker.projectId ||
        latest?.id !== worker.runId ||
        latest.status !== "failed" ||
        !isRecord(failure) ||
        failure.class !== "usage_limit" ||
        typeof failure.resetAt !== "string" ||
        !Number.isFinite(Date.parse(failure.resetAt)) ||
        typeof input.providerInstanceId !== "string" ||
        thread.providerInstanceId !== input.providerInstanceId ||
        basis(store, id) !== before ||
        !worker.runId
      )
        throw new Error("The exact provider, failed run and native reset time were not verified.");
      let receipt: ResumeAuthorization = {
        workId: id,
        threadId: worker.threadId,
        runId: worker.runId,
        providerInstanceId: input.providerInstanceId,
        resetAt: failure.resetAt,
        status: "awaiting-native-control",
        armed: false,
        nativeRecovery: thread.limitRecovery ?? null,
        reason: input.reason,
        blocker:
          "The native per-thread Resume at reset control is not exposed by the connected MCP catalog. The paired worker stream has orchestration:read only. No timer or dispatch was armed.",
        constraints:
          "Same accepted provider only. Verify the owner, pending questions and exclusive root-writer availability before continuation. Preserve unrelated holds.",
        authority,
        recordedAt: stamp(),
      };
      const manualHold = held(store, rows);
      if (this.autonomy && !manualHold) {
        const owner = rows.find((row) =>
          store
            .get(`workers:${row.id}`, [])
            .some((saved) => saved.threadId === worker.threadId && saved.runId === worker.runId),
        );
        if (!owner) throw new Error("The accepted reset owner changed.");
        const wake = this.autonomy.schedule({
          workId: owner.id,
          threadId: worker.threadId,
          runId: worker.runId,
          kind: "usage-reset",
          at: failure.resetAt,
          timeZone: "UTC",
          identity: `usage-reset:${failure.resetAt}`,
          reason: input.reason,
        });
        receipt = {
          ...receipt,
          status: "waiting-for-reset",
          armed: true,
          wakeKey: wake.key,
          blocker: null,
        };
      }
      store.transaction(() => {
        store.set(`task-resume-authorization:${id}`, receipt);
        store.set(key, { fingerprint, receipt });
      });
      return receipt;
    }
    if (input.action === "assign-cleanup") {
      if (
        !Array.isArray(input.releaseIds) ||
        !input.releaseIds.length ||
        input.releaseIds.length > 10 ||
        input.releaseIds.some(
          (releaseId) =>
            !verifiedShipments(store, store.all("work")).some(
              (release) => release.id === releaseId,
            ),
        )
      )
        throw new Error("Assign only exact verified shipment cleanup obligations.");
      if (held(store, rows)) throw new Error("Retain cleanup owner holds and stops.");
      const results = await this.verify(id, input.results ?? [], false, false, true);
      if (basis(store, id) !== before)
        throw new Error("The cleanup owner changed during verification.");
      const releaseIds = input.releaseIds;
      const receipt = {
        status: "cleanup-required",
        results,
        workId: id,
        releaseIds,
        reason: input.reason,
        authority,
        recordedAt: stamp(),
      } satisfies LifecycleCommandReceipt;
      store.transaction(() => {
        for (const releaseId of releaseIds) store.set(`task-cleanup-owner:${releaseId}`, receipt);
        store.set(key, { fingerprint, receipt });
      });
      return receipt;
    }
    if (input.action === "bind-hold") {
      const plan = store.get("ordered-work"),
        item = plan?.items.find((item) => item.id === input.planItemId);
      if (
        !plan ||
        !item ||
        plan.version !== input.planVersion ||
        item.gate !== "deferred" ||
        (item.workId && root(store, item.workId) !== id)
      )
        throw new Error(
          "Bind only the exact existing deferred plan scope without changing its authority.",
        );
      await this.verify(id);
      if (store.get("ordered-work")?.version !== input.planVersion || basis(store, id) !== before)
        throw new Error("The plan or owner changed during hold verification.");
      const projects = [...new Set(workersOf(store, rows).map((worker) => worker.projectId))];
      if (
        !projects.every(
          (projectId): projectId is string =>
            typeof projectId === "string" &&
            !!store.get("discovery")?.projects.some((project) => project.id === projectId),
        )
      )
        throw new Error("The original project is not authorized.");
      item.workId = id;
      item.projectIds = projects;
      item.revision++;
      item.delivery = null;
      plan.version++;
      plan.updatedAt = stamp();
      const receipt = {
        workId: id,
        status: "held",
        planItemId: item.id,
        projectIds: projects,
        reason: input.reason,
        authority,
        recordedAt: stamp(),
      } satisfies LifecycleCommandReceipt;
      store.transaction(() => {
        store.set("ordered-work", plan);
        store.set(key, { fingerprint, receipt });
      });
      return receipt;
    }
    if (held(store, rows))
      throw new Error("Explicit holds, stops and user checks must remain unfinished.");
    const delivered = input.action === "complete" ? workerDelivery(store, id) : null;
    if (
      (input.results != null && !Array.isArray(input.results)) ||
      (!input.results?.length && !delivered)
    )
      throw new Error(
        "Supply exact accepted terminal item identities or a verified worker handoff.",
      );
    const results = await this.verify(
      id,
      input.results,
      input.action === "complete",
      false,
      input.action === "supersede",
    );
    let result: LifecycleResult;
    if (input.action === "complete") {
      const cleanupReleases = store
        .get("release-events", [])
        .filter(
          (release) =>
            root(store, store.get(`task-cleanup-owner:${release.id}`)?.workId ?? release.workId) ===
              id && store.get(`shipment-cleanup:${release.id}`)?.required,
        );
      const cleanupVerified =
        cleanupReleases.length > 0 &&
        cleanupReleases.every((release) => {
          const receipt = store.get(`shipment-cleanup:${release.id}`);
          return (
            receipt?.status === "completed" && receipt.inventoryComplete && !!receipt.checkedAt
          );
        });
      if (delivered && workerDelivery(store, id) !== delivered)
        throw new Error("The worker handoff changed during completion verification.");
      const blocker = completionBlocker(store, id, cleanupVerified || !!delivered);
      if (blocker) throw new Error(blocker);
      const releases = verifiedShipments(store, rows).filter((release) => !release.partial);
      if (
        (rows.some((row) => store.get(`release-required:${row.id}`)) ||
          bindings(store, rows).some(
            (item: { completion: string }) => item.completion === "shipment",
          )) &&
        !releases.length
      )
        throw new Error("Required shipment has no verified release receipt.");
      result = {
        status: releases.length ? "shipped" : "done",
        completion: "delivery",
        releaseIds: releases.map((release) => release.id),
        ...(delivered ? { workerDeliveryId: delivered } : {}),
      };
    } else if (input.action === "supersede") {
      if (!input.successorWorkId) throw new Error("Choose a distinct canonical remaining owner.");
      const successor = root(store, input.successorWorkId);
      if (
        successor === id ||
        !workById(store, successor) ||
        taskLifecycle(store, successor)?.status === "superseded"
      )
        throw new Error("Choose a distinct canonical remaining owner.");
      if (!Array.isArray(input.transfers) || !input.transfers.length || input.transfers.length > 8)
        throw new Error("Account for delivered and remaining scope with exact owners.");
      const targets = new Set([successor]);
      for (const transfer of input.transfers) {
        if (
          typeof transfer.scope !== "string" ||
          !transfer.scope.trim() ||
          transfer.scope.length > 1500 ||
          !workById(store, transfer.workId) ||
          root(store, transfer.workId) === id
        )
          throw new Error("Each scope transfer needs a distinct existing owner and bounded scope.");
        targets.add(root(store, transfer.workId));
      }
      for (const target of targets) {
        if (taskLifecycle(store, target)?.status === "superseded")
          throw new Error("Transfer scope directly to its canonical owner.");
        // eslint-disable-next-line react-doctor/async-await-in-loop -- each transfer target is verified before the supersession is recorded
        await this.verify(target, [], false, true);
      }
      result = { status: "superseded", successorWorkId: successor, transfers: input.transfers };
    } else throw new Error("Unknown lifecycle action.");
    if (basis(store, id) !== before || held(store, taskRows(store, id)))
      throw new Error("The task changed during lifecycle verification.");
    assertAuthority();
    const receipt: LifecycleReceipt = {
      ...result,
      workId: id,
      basis: before,
      reason: input.reason.trim(),
      results,
      authority,
      recordedAt: stamp(),
    };
    store.transaction(() => {
      store.set(`task-lifecycle:${id}`, receipt);
      store.set(key, { fingerprint, receipt });
    });
    return receipt;
  }
}
