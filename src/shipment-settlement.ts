import { ownerRequestId, requestProgress } from "./request-owner.ts";
import type { ReleaseEvent } from "../native-viewers/src/lib/api.ts";
import type { ShipmentSettlementRecord } from "./shared/task-records.ts";
import type { ChatProjection } from "./chat/contracts.ts";
import type { T3ToolOutput } from "./shared/t3-contracts.ts";
import { errorMessage, isRecord } from "./shared/json.ts";
import type { T3 } from "./t3.ts";
import {
  closeoutSubjects,
  closeoutSource,
  closeoutAttempt,
  environmentClient,
  workerEnvironmentIds,
  completedShipmentRun,
  verifiedCloseoutDelivery,
} from "./shipment-closeout.ts";
import { workerEnvironment } from "./connections.ts";
import { canonicalTaskId, continuationGate } from "./autonomous-coordination.ts";
import type { Store } from "./store.ts";
import { recordRelease } from "./releases.ts";

const stamp = () => new Date().toISOString();

// Shipment evidence and native thread settlement are separate durable receipts.
// No worktree, branch, deployment or release mutation happens here.
export class ShipmentSettlement {
  store: Store;
  t3: T3;
  notify: (topics?: string[]) => void;
  inflight = new Map<string, Promise<ShipmentSettlementRecord>>();
  flushing: Promise<void> | null = null;
  closed = false;
  unsubscribe?: () => void;
  /** Reads a thread's native controls from the T3 environment that owns it. */
  readControls?: (threadId: string, environmentId?: string) => Promise<ChatProjection>;
  recordDelivery = recordRelease;

  constructor(store: Store, t3: T3, notify: (topics?: string[]) => void = () => {}) {
    this.store = store;
    this.t3 = t3;
    this.notify = notify;
    this.inflight = new Map();
  }
  start() {
    this.unsubscribe = this.store.subscribe((table: string, key = "") => {
      for (const release of this.affected(table, key)) this.enqueue(release);
    });
    for (const release of this.subjects()) this.enqueue(release);
  }
  subjects() {
    return closeoutSubjects(this.store, workerEnvironmentIds(this.t3));
  }
  /** True when the work id is this release's task or one of its accepted revisions. */
  owns(release: ReleaseEvent, workId: string) {
    const task = canonicalTaskId(this.store, release.workId);
    return (
      canonicalTaskId(this.store, workId) === task ||
      !!requestProgress(this.store, task)?.revisions?.some((revision) => revision.workId === workId)
    );
  }
  /** Releases whose settlement readiness a write could change; irrelevant writes never walk release history. */
  affected(table: string, key: string) {
    let match: (release: ReleaseEvent) => boolean;
    if (table === "work") match = (release) => this.owns(release, key);
    else if (table !== "settings") return [];
    else if (
      /^(release-events|shipment-closeouts|queue|worker-stream-auth|connection(:env-[^:]+)?)$/.test(
        key,
      )
    )
      match = () => true;
    else if (key.startsWith("release-source:"))
      match = (release) => release.id === key.slice("release-source:".length);
    else {
      const workId = key.startsWith("worker-wake:")
        ? this.store.get(key as `worker-wake:${string}`)?.workId
        : /^(?:workers|goal|work-goal|stop|assessment-source):(.+)$/.exec(key)?.[1];
      if (!workId) return [];
      match = (release) => this.owns(release, workId);
    }
    return this.subjects().filter(match);
  }
  enqueue(release: ReleaseEvent) {
    if (
      this.store.get(`shipment-settlement:${release.id}`)?.status === "settled" &&
      verifiedCloseoutDelivery(this.store, release.id)
    )
      return;
    const key = `shipment-settlement-due:${release.id}` as const,
      previous = this.store.get(key);
    this.store.set(key, { revision: (previous?.revision ?? 0) + 1, pending: true });
    queueMicrotask(() => {
      if (!this.closed) void this.flush();
    });
  }
  /**
   * Completion bookkeeping for one task: record durable due receipts for its own releases
   * and settle them behind the caller. A task without releases does no work at all.
   */
  scheduleTask(workId: string) {
    const releases = this.subjects().filter((release) => this.owns(release, workId));
    for (const release of releases) this.enqueue(release);
    return releases.map((release) => release.id);
  }
  flush() {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      for (const release of closeoutSubjects(this.store, workerEnvironmentIds(this.t3))) {
        const key = `shipment-settlement-due:${release.id}` as const;
        // A completion can land while an earlier deferral is in flight. Consume
        // that newer revision only after another exact verification pass.
        while (!this.closed && this.store.get(key)?.pending) {
          const due = this.store.get(key);
          if (!due) break;
          // eslint-disable-next-line react-doctor/async-await-in-loop -- a newer settlement revision is consumed only after the previous verification pass
          await this.settle(release);
          if (this.store.get(key)?.revision === due.revision)
            this.store.set(key, { ...due, pending: false });
        }
      }
    })().finally(() => {
      this.flushing = null;
      if (
        !this.closed &&
        closeoutSubjects(this.store, workerEnvironmentIds(this.t3)).some(
          (release) => this.store.get(`shipment-settlement-due:${release.id}`)?.pending,
        )
      )
        queueMicrotask(() => {
          if (!this.closed) void this.flush();
        });
    });
    return this.flushing;
  }
  close() {
    this.closed = true;
    this.unsubscribe?.();
  }
  reconcile(releaseId?: string) {
    return (async () => {
      const results = [];
      for (const release of closeoutSubjects(this.store, workerEnvironmentIds(this.t3)).filter(
        (item) => !releaseId || item.id === releaseId,
      )) {
        const prior = this.store.get(`shipment-settlement:${release.id}`);
        if (
          !releaseId &&
          prior?.status !== "settled" &&
          Date.now() - Date.parse(prior?.checkedAt ?? "") < 60000
        )
          continue;
        // eslint-disable-next-line react-doctor/async-await-in-loop -- settlements verify one release at a time against the shared store
        results.push(await this.settle(release));
      }
      return results;
    })();
  }
  settle(release: ReleaseEvent) {
    if (this.inflight.has(release.id)) return this.inflight.get(release.id)!;
    const promise = this.perform(release).finally(() => this.inflight.delete(release.id));
    this.inflight.set(release.id, promise);
    return promise;
  }
  async perform(release: ReleaseEvent) {
    // Retry only the already registered exact receipt. This verifies delivery in place;
    // it never starts a model, deploys or asks the user to approve completed work again.
    const attempt = closeoutAttempt(this.store, release.id);
    if (
      attempt &&
      !verifiedCloseoutDelivery(this.store, release.id) &&
      !continuationGate(this.store, attempt.delivery.workId)
    ) {
      try {
        const verified = await this.recordDelivery(this.store, this.t3, {
          workId: attempt.delivery.workId,
          projectId: attempt.delivery.projectId,
          repository: new URL(attempt.delivery.repositoryUrl).pathname.slice(1),
          commit: attempt.delivery.commit,
          version: attempt.delivery.version,
          summary: attempt.delivery.summary,
          changes: attempt.delivery.changes,
          checks: attempt.delivery.checks,
          threadId: attempt.source.threadId,
          runId: attempt.source.runId,
          itemId: attempt.source.itemId,
        });
        release = { ...verified, id: release.id };
      } catch {
        // recordRelease retains the exact verification error. Independent cleanup
        // and native settlement still proceed when their own guards permit it.
      }
    }
    const { store } = this,
      source = closeoutSource(store, release.id),
      environmentId = source?.environmentId;
    // The release is settled through the computer that ran it, which may not be this host's T3.
    const t3 = environmentClient(this.t3, environmentId);
    const key = `shipment-settlement:${release.id}` as const;
    const old = store.get(key);
    const save = (patch: Partial<ShipmentSettlementRecord> & { status: string }) => {
      const record: ShipmentSettlementRecord = {
        ...old,
        releaseId: release.id,
        ...source,
        ...patch,
        checkedAt: stamp(),
      };
      store.set(key, record);
      this.notify(["work", "connection", "releases"]);
      return record;
    };
    if (old?.status === "settled")
      return old.reason ? save({ status: "settled", reason: null }) : old;
    const scopeClear = () => {
      const work = store.all("work", "id=?", release.workId)[0];
      const workers = store.get(`workers:${release.workId}`, []);
      const goal = requestProgress(store, ownerRequestId(store, release.workId));
      return (
        (work?.status === "completed" ||
          (work?.status === "waiting_for_workers" &&
            verifiedCloseoutDelivery(store, release.id))) &&
        !continuationGate(store, release.workId) &&
        !store.get(`stop:${work.id}`) &&
        !store.get(`stopped-run:${source?.runId}`) &&
        workerEnvironment(store, work.id) === environmentId &&
        workers.some(
          (worker) =>
            worker.environmentId === environmentId &&
            worker.threadId === source?.threadId &&
            worker.runId === source?.runId,
        ) &&
        !workers.some(
          (worker: { status: string }) =>
            !["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(
              worker.status,
            ),
        ) &&
        !(goal?.parts ?? []).some((part: { state: string }) => part.state !== "done") &&
        !(goal?.revisions ?? []).some((revision) => store.get(`stop:${revision.workId}`)) &&
        !store
          .get("queue", [])
          .some(
            (item) =>
              (item.workId === work.id ||
                goal?.revisions?.some((revision) => revision.workId === item.workId)) &&
              !["completed", "cancelled"].includes(item.status),
          )
      );
    };
    if (
      !source ||
      !t3 ||
      ((release.status !== "shipped" ||
        !("verification" in source) ||
        source.verification !== "github_default_branch_and_package_version") &&
        !closeoutAttempt(store, release.id)) ||
      source.environmentId !== environmentId ||
      !scopeClear()
    )
      return save({
        status: "deferred",
        reason: "Shipment verification, ownership or unfinished scope prevents settlement.",
      });
    try {
      const read = () =>
        t3.call("t3_thread_read", {
          threadId: source.threadId,
          itemId: source.itemId,
          maxCharsPerItem: 12000,
          runLimit: 50,
        });
      const safe = (page: T3ToolOutput<"t3_thread_read">) =>
        page.thread.threadId === source.threadId &&
        page.thread.projectId === release.projectId &&
        !page.thread.parentThreadId &&
        !page.thread.archived &&
        !page.thread.snoozed &&
        !page.thread.activeRunId &&
        page.thread.pendingRequestCount === 0 &&
        completedShipmentRun(page, source.runId);
      let page = await read();
      if (!safe(page))
        return save({
          status: "deferred",
          reason:
            "The shipment thread has pending input, a newer run or is no longer an idle terminal worker.",
        });
      const result = page.items?.find(
        (item) =>
          item.itemId === source.itemId &&
          item.runId === source.runId &&
          item.type === "assistant_message" &&
          item.createdBy === "agent" &&
          item.sourceThreadId === source.threadId &&
          item.visibility === "local",
      );
      if (
        !result?.text?.includes(release.commit) ||
        !result.text.includes(release.version) ||
        result.textTruncated ||
        result.nextTextOffset != null
      )
        return save({
          status: "deferred",
          reason: "The exact complete terminal shipment result could not be inspected.",
        });
      const [pending, queued] = await Promise.all([
        t3.call("t3_pending_request_list", { threadId: source.threadId }),
        t3.call("t3_queue_list", { threadId: source.threadId, limit: 1 }),
      ]);
      if (
        !Array.isArray(pending.requestIds) ||
        !Array.isArray(queued.items) ||
        pending.requestIds.length ||
        queued.items.length ||
        queued.nextCursor != null
      )
        return save({
          status: "deferred",
          reason: "The worker has pending input or a queued follow-up.",
        });
      // Native settlement guards active runs and blocking input. Inspect all
      // queued work here because its lifecycle may cancel automatic follow-ups.
      page = await read();
      if (!safe(page) || t3.connection()?.environmentId !== environmentId || !scopeClear())
        return save({
          status: "deferred",
          reason: "The worker or assignment changed during settlement verification.",
        });
      if (page.thread.settled)
        return save({
          status: "settled",
          reason: null,
          acknowledgement: old?.acknowledgement ?? "native-thread-read",
          settledAt: page.thread.settledAt,
          verifiedAt: stamp(),
        });
      if (["sending", "unconfirmed"].includes(old?.status ?? ""))
        return save({
          status: "unconfirmed",
          reason:
            "A previous settlement acknowledgement is uncertain; no duplicate mutation was sent.",
        });
      if (!this.readControls)
        return save({
          status: "deferred",
          reason:
            "Native thread controls require the paired orchestration read connection before automatic settlement.",
        });
      const projection = await this.readControls(source.threadId, source.environmentId),
        controls = projection.thread;
      if (
        controls?.id !== source.threadId ||
        controls.projectId !== release.projectId ||
        !Array.isArray(projection.providerThreads) ||
        !Array.isArray(projection.subagents) ||
        controls.pinnedAt != null ||
        controls.autoSettleDisabledAt != null ||
        ["active", "unsettled"].includes(controls.settledOverride ?? "") ||
        projection.providerThreads?.some(
          (thread) =>
            Array.isArray(thread.pendingBackgroundTasks) && thread.pendingBackgroundTasks.length,
        ) ||
        projection.subagents?.some(
          (child: { status: string }) =>
            !["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(
              child.status,
            ),
        )
      )
        return save({
          status: "deferred",
          reason:
            "Native pin, explicit keep-active, pending background work or changed thread controls prevent automatic settlement.",
        });
      for (const child of projection.subagents) {
        if (!child.childThreadId) continue;
        const [state, queue] = await Promise.all([
          t3.call("t3_thread_read", {
            threadId: child.childThreadId,
            limit: 1,
            runLimit: 1,
            maxCharsPerItem: 1,
          }),
          t3.call("t3_queue_list", { threadId: child.childThreadId, limit: 1 }),
        ]);
        if (
          state.thread.threadId !== child.childThreadId ||
          state.thread.projectId !== release.projectId ||
          state.thread.activeRunId ||
          state.thread.pendingRequestCount ||
          !Array.isArray(queue.items) ||
          queue.items.length ||
          queue.nextCursor != null
        )
          return save({
            status: "deferred",
            reason: "A descendant has pending input, active work or a queued follow-up.",
          });
      }
      page = await read();
      if (!safe(page) || !scopeClear() || t3.connection()?.environmentId !== environmentId)
        return save({
          status: "deferred",
          reason: "The worker or assignment changed during native control verification.",
        });
      save({ status: "sending", attemptedAt: stamp() });
      const acknowledgement = await t3.call("t3_thread_organize", {
        threadId: source.threadId,
        action: "settle",
      });
      if (
        !isRecord(acknowledgement) ||
        !Number.isSafeInteger(acknowledgement.sequence) ||
        acknowledgement.settlesWhenTurnEnds
      )
        return save({
          status: "unconfirmed",
          acknowledgement,
          reason: "Native settlement has not acknowledged an immediate idle settlement.",
        });
      page = await read();
      if (!safe(page) || !page.thread.settled || t3.connection()?.environmentId !== environmentId)
        return save({
          status: "unconfirmed",
          acknowledgement,
          reason:
            "The native settlement acknowledgement could not be verified against the exact terminal thread.",
        });
      return save({
        status: "settled",
        reason: null,
        acknowledgement,
        settledAt: page.thread.settledAt,
        verifiedAt: stamp(),
      });
    } catch (error) {
      const attempt = store.get(key);
      return save({
        status: ["sending", "unconfirmed"].includes(attempt?.status ?? "")
          ? "unconfirmed"
          : "deferred",
        reason: errorMessage(error),
        ...(attempt?.attemptedAt ? { attemptedAt: attempt.attemptedAt } : {}),
      });
    }
  }
}
