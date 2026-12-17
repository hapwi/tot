import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { bindActingFor } from "../acting-for.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { terminalRunStatuses } from "../shared/live-thread.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { Store } from "../store.ts";
import { automationPaused } from "./automation-pause.ts";
import { latestExecutedRun, type ChatProjection } from "./contracts.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { localQaLeases, qaLeaseDependency, type QaLeaseDependency, type QaLeaseSource } from "./project-qa-leases.ts";
import { workerOwner } from "./project-worker-control.ts";

export const projectCheckoutTool: McpTool = {
  name: "tot_project_checkout",
  description: "Use wait when an exact unfinished worker has yielded to a different writer of the same checkout. This records a snooze without sending a worker message. Use release for that exact wait after the writer explicitly hands back the checkout. Tot continues the same authorized owner when the checkout is idle and it has no hold, stop or pending decision. Read tot_project_workers for status instead of sending a status prompt. Do not use this for new work, devices, or approvals.",
  inputSchema: {
    type: "object",
    properties: {
      action: { enum: ["wait", "release"] },
      threadId: { type: "string" },
      runId: { type: "string" },
      blockingThreadId: { type: "string" },
      blockingRunId: { type: "string" },
    },
    required: ["action", "threadId", "runId", "blockingThreadId", "blockingRunId"],
    additionalProperties: false,
  },
};

export const workerQaWaitTool: McpTool = {
  name: "tot_qa_wait",
  description: "Register a QA resource wait for your current run after finishing all independent work when the simulator or build cache is leased by another QA run. Pass the exact QA host ('local' on the same Mac, or the configured Mac device host ID), simulator UDID, and 24-character hex build-cache key. Then end your turn without polling; Tot snoozes this worker and wakes it once when both leases clear.",
  inputSchema: {
    type: "object",
    properties: {
      host: { type: "string", description: "QA host ID: 'local' on the same Mac, or the configured Mac device host ID." },
      deviceId: { type: "string", description: "Exact simulator UDID." },
      cacheKey: { type: "string", description: "Exact 24-character hex build-cache key from the QA runner." },
    },
    required: ["host", "deviceId", "cacheKey"],
    additionalProperties: false,
  },
};

export const projectQaWaitTool: McpTool = {
  name: "tot_project_qa_wait",
  description: "Record a QA resource wait for an exact unfinished worker run that yielded for a busy simulator or build cache. Pass the worker's exact threadId, runId, QA host ID ('local' or configured Mac device host ID), simulator UDID, and 24-character hex build-cache key. Tot snoozes the worker once its turn ends and wakes it once when both QA runner leases clear, without lifting holds, stops, or approvals. There is no manual release; only the QA runner's leases clearing wakes the worker.",
  inputSchema: {
    type: "object",
    properties: {
      threadId: { type: "string" },
      runId: { type: "string" },
      host: { type: "string" },
      deviceId: { type: "string" },
      cacheKey: { type: "string" },
    },
    required: ["threadId", "runId", "host", "deviceId", "cacheKey"],
    additionalProperties: false,
  },
};

type WaitOwner = {
  environmentId: string;
  projectId: string;
  parentThreadId: string;
  threadId: string;
  runId: string;
  originId: string;
  taskId?: string;
  dispatch: string;
  commandId: string;
  phase: "waiting" | "released" | "accepted" | "retired";
};

type CheckoutWait = WaitOwner & {
  qa?: never;
  blockingThreadId: string;
  blockingRunId: string;
  checkout: string;
};

type QaWait = WaitOwner & {
  qa: QaLeaseDependency;
  branch: string | null;
  worktreePath: string | null;
  checkout: string;
};

export type WorkerWait = CheckoutWait | QaWait;

// Keep #1764's saved checkout rows readable without migrating them.
export const projectWorkerWaitPrefix = "project-checkout-wait:";
const prefix = projectWorkerWaitPrefix;
export const workerWaitKey = (environmentId: string, threadId: string) => `${prefix}${environmentId}:${threadId}`;
type Worker = Pick<ChatProjection["thread"],
  "id" | "latestRunId" | "projectId" | "lineage">;

export function projectWorkerWait(store: Pick<Store, "get">, environmentId: string | undefined, thread: Worker) {
  if (!environmentId || !thread.latestRunId) return;
  const wait = store.get<WorkerWait>(workerWaitKey(environmentId, thread.id));
  if ((wait?.phase === "waiting" || wait?.phase === "released") && wait.runId === thread.latestRunId &&
      wait.projectId === thread.projectId && wait.parentThreadId === thread.lineage.parentThreadId &&
      !store.get(`stopped-run:${wait.runId}`) && !store.get(`stop:${wait.originId}`) &&
      !(wait.taskId && store.get(`stop:${wait.taskId}`)) &&
      !store.get(`closed-worker:${environmentId}:${thread.id}`)) return wait;
}

function hasInput(projection: ChatProjection, exceptRun?: string) {
  return projection.runs.some(run => run.id !== exceptRun && !terminalRunStatuses.has(run.status)) ||
    projection.runtimeRequests.some(request => request.status === "pending") ||
    projection.providerThreads.some(thread => thread.id === projection.thread.activeProviderThreadId &&
      Boolean(thread.pendingBackgroundTasks?.length));
}

export class ProjectWorkerWaits {
  private checking: Promise<void> | null = null;
  private changed = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private retryAt = Infinity;
  private closed = false;
  private readonly qaWatches = new Map<string, { close: () => void }>();
  private readonly activeQaWakes = new Map<string, { device: string; cache: string }>();
  private readonly chat: T3ChatCoordinator;
  private readonly qaLeases: QaLeaseSource;
  constructor(chat: T3ChatCoordinator, qaLeases = localQaLeases()) {
    this.chat = chat;
    this.qaLeases = qaLeases;
  }

  close() {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    for (const entry of this.qaWatches.values()) entry.close();
    this.qaWatches.clear();
    this.activeQaWakes.clear();
  }

  private checkAt(at: number) {
    if (this.closed || at >= this.retryAt) return;
    if (this.retry) clearTimeout(this.retry);
    this.retryAt = at;
    this.retry = setTimeout(() => {
      this.retry = null;
      this.retryAt = Infinity;
      void this.check();
    }, Math.min(2_147_483_647, Math.max(1, at - Date.now())));
    this.retry.unref?.();
  }

  private records(environmentId: string) {
    return this.chat.store.statement(
      `SELECT value FROM settings WHERE key GLOB ? AND json_extract(value,'$.environmentId') = ?
       AND (json_extract(value,'$.phase') = 'released' OR
           (json_extract(value,'$.phase') = 'waiting' AND json_type(value,'$.qa') = 'object'))
       ORDER BY rowid`,
    ).all(`${prefix}*`, environmentId).map(row => JSON.parse(String(row.value)) as WorkerWait);
  }

  private owner(wait: Pick<WaitOwner, "environmentId" | "parentThreadId" | "runId">,
    projection: ChatProjection) {
    const { store } = this.chat;
    const owner = workerOwner(this.chat, wait.environmentId, projection.thread, wait.runId,
      wait.parentThreadId, false, projection.runs);
    if (!owner || owner.route !== "child" || owner.stopped ||
        store.get(`stopped-run:${wait.runId}`) || store.get(`report-only:${owner.originId}`) ||
        continuationGate(store, owner.originId) ||
        (owner.taskId && continuationGate(store, owner.taskId))) return null;
    return owner;
  }

  async record(parent: ChatProjection["thread"], args: Record<string, unknown>, assertCurrent: () => void) {
    const { action, threadId, runId, blockingThreadId, blockingRunId } = args;
    if ((action !== "wait" && action !== "release") ||
        typeof threadId !== "string" || typeof runId !== "string" || !threadId || !runId ||
        typeof blockingThreadId !== "string" || typeof blockingRunId !== "string" ||
        !blockingThreadId || !blockingRunId || threadId === blockingThreadId || !parent.projectId)
      throw new Error("Choose the exact waiting worker, writer and their runs.");
    const session = this.chat.requireSession();
    const { environmentId } = session;
    const { rpc, store } = this.chat;
    const recordKey = workerWaitKey(environmentId, threadId);
    const requested = { environmentId, projectId: parent.projectId, parentThreadId: parent.id,
      threadId, runId, blockingThreadId, blockingRunId };
    const same = (saved: WorkerWait | null) => saved && !saved.qa && Object.entries(requested)
      .every(([field, value]) => saved[field as keyof CheckoutWait] === value);
    const current = () => {
      assertCurrent();
      if (this.chat.session()?.epoch !== session.epoch || rpc.runtime().environmentId !== environmentId)
        throw new Error("The project host changed.");
    };
    const existing = store.get<WorkerWait>(recordKey);
    if (same(existing) && (action === "wait" || existing?.phase !== "waiting")) {
      current();
      return { threadId, runId, status: existing!.phase };
    }
    const [subject, blocker, projects] = await Promise.all([
      rpc.request("orchestration.getThreadProjection", { threadId }),
      rpc.request("orchestration.getThreadProjection", { threadId: blockingThreadId }),
      rpc.projectSnapshot(),
    ]);
    const root = projects.find(project => project.id === parent.projectId)?.workspaceRoot;
    const owner = this.owner(requested, subject);
    if (!root || !owner || subject.thread.id !== threadId || subject.thread.projectId !== parent.projectId ||
        blocker.thread.id !== blockingThreadId || blocker.thread.projectId !== parent.projectId ||
        latestExecutedRun(subject.runs)?.id !== runId || latestExecutedRun(blocker.runs)?.id !== blockingRunId)
      throw new Error("The exact project checkout owners or runs changed.");
    const [checkout, occupied] = await Promise.all([
      realpath(subject.thread.worktreePath ?? root), realpath(blocker.thread.worktreePath ?? root),
    ]);
    current();
    if (checkout !== occupied || this.owner(requested, subject)?.dispatch !== owner.dispatch)
      throw new Error("The worker does not share the writer's checkout or its assignment changed.");
    const before = store.get<WorkerWait>(recordKey);
    if (action === "wait") {
      if (same(before)) return { threadId, runId, status: before!.phase };
      if (before?.commandId !== existing?.commandId)
        throw new Error("The worker's resource wait changed. Read its current run.");
      if (before?.runId === runId && (before.qa || before.phase === "released"))
        throw new Error("This run already has a resource wait or continuation in progress.");
      const commandId = `tot-checkout-continue:${createHash("sha256").update(JSON.stringify(requested)).digest("hex")}`;
      store.set(recordKey, { ...requested, originId: owner.originId, dispatch: owner.dispatch,
        taskId: latestExecutedRun(subject.runs)?.delegatedTaskId ?? owner.taskId,
        checkout, commandId, phase: "waiting" } satisfies CheckoutWait);
      return { threadId, runId, status: "waiting" };
    }
    if (!before || before.qa || !same(before) || before.checkout !== checkout ||
        before.dispatch !== owner.dispatch || hasInput(blocker))
      throw new Error("Wait for the exact writer to finish and hand back the checkout.");
    if (this.records(environmentId).some(wait => !wait.qa && wait.threadId !== threadId &&
        wait.checkout === checkout && wait.phase === "released"))
      throw new Error("This checkout already has a continuation in progress.");
    const released = { ...before, phase: "released" } as const;
    store.set(recordKey, released);
    void this.check();
    return { threadId, runId, status: "released" };
  }

  async recordQaWait(parent: Pick<ChatProjection["thread"], "id" | "projectId">,
    input: { threadId: string; runId: string; dependency: QaLeaseDependency }, assertCurrent: () => void) {
    const { threadId, runId } = input;
    const qa = qaLeaseDependency(input.dependency);
    if (!threadId || !runId || !parent.projectId || !(await this.qaLeases.supports(qa.host)))
      throw new Error("The exact worker and a supported QA lease host are required.");
    const session = this.chat.requireSession();
    const { environmentId } = session;
    const { rpc, store } = this.chat;
    const requested = { environmentId, projectId: parent.projectId, parentThreadId: parent.id, threadId, runId, qa };
    const recordKey = workerWaitKey(environmentId, threadId);
    const commandId = `tot-qa-continue:${createHash("sha256").update(JSON.stringify(requested)).digest("hex")}`;
    const before = store.get<WorkerWait>(recordKey);
    const current = () => {
      assertCurrent();
      if (this.closed || this.chat.session()?.epoch !== session.epoch || rpc.runtime().environmentId !== environmentId)
        throw new Error("The project host changed.");
    };
    if (before?.commandId === commandId) {
      current();
      if (before.phase === "waiting") void this.check();
      return { threadId, runId, status: before.phase };
    }
    const [subject, projects] = await Promise.all([
      rpc.request("orchestration.getThreadProjection", { threadId }),
      rpc.projectSnapshot(),
    ]);
    const root = projects.find(project => project.id === parent.projectId)?.workspaceRoot;
    if (!root) throw new Error("The worker's project checkout is unavailable.");
    const checkout = await realpath(subject.thread.worktreePath ?? root);
    current();
    const existing = store.get<WorkerWait>(recordKey);
    if (existing?.commandId === commandId) {
      if (existing.phase === "waiting") void this.check();
      return { threadId, runId, status: existing.phase };
    }
    if (existing?.runId === runId) throw new Error("This run already has a resource wait.");
    if (existing?.commandId !== before?.commandId)
      throw new Error("The worker's resource wait changed. Read its current run.");
    const source = latestExecutedRun(subject.runs);
    const owner = this.owner(requested, subject);
    if (!owner || subject.thread.id !== threadId || subject.thread.projectId !== parent.projectId ||
        store.get(`closed-worker:${environmentId}:${threadId}`) ||
        source?.id !== runId || !["running", "completed"].includes(source.status) || hasInput(subject, runId))
      throw new Error("Choose the exact unfinished project worker run that yielded for QA.");
    store.set(recordKey, { ...requested, originId: owner.originId, dispatch: owner.dispatch,
      taskId: source.delegatedTaskId ?? owner.taskId, branch: subject.thread.branch,
      worktreePath: subject.thread.worktreePath, checkout, commandId, phase: "waiting" } satisfies QaWait);
    void this.check();
    return { threadId, runId, status: "waiting" as const };
  }

  onThreadChanged(threadId: string) {
    const environmentId = this.chat.session()?.environmentId;
    if (!this.closed && environmentId &&
        (this.activeQaWakes.has(threadId) ||
          this.records(environmentId).some(wait => !wait.qa || wait.threadId === threadId)))
      void this.check();
  }

  check(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.checking) {
      this.changed = true;
      return this.checking;
    }
    this.checking = Promise.resolve().then(async () => {
      try {
        do {
          this.changed = false;
          if (!this.closed) await this.sweep();
        } while (this.changed && !this.closed);
      } finally {
        this.checking = null;
      }
    });
    return this.checking;
  }

  private async sweep() {
    const session = this.chat.session();
    if (!session) return;
    const { environmentId } = session;
    const rows = this.records(environmentId);
    await this.watchQa(rows);
    for (const [threadId] of Array.from(this.activeQaWakes)) {
      const projection = await Promise.resolve()
        .then(() => this.chat.rpc.request("orchestration.getThreadProjection", { threadId }))
        .catch(() => null);
      if (!projection || !hasInput(projection)) this.activeQaWakes.delete(threadId);
    }
    for (const wait of rows) {
      if (wait.qa) {
        const device = `${wait.qa.host}:${wait.qa.deviceId}`;
        const cache = `${wait.qa.host}:${wait.qa.cacheKey}`;
        const contended = [...this.activeQaWakes.entries()].some(
          ([threadId, wake]) => threadId !== wait.threadId && (wake.device === device || wake.cache === cache),
        );
        if (contended) continue;
      }
      // Reconcile each dispatch before considering another wait.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      await this.continue(wait, session.epoch, () => {
        if (!wait.qa) return;
        this.activeQaWakes.set(wait.threadId, {
          device: `${wait.qa.host}:${wait.qa.deviceId}`,
          cache: `${wait.qa.host}:${wait.qa.cacheKey}`,
        });
      }).catch(() => this.checkAt(Date.now() + 5000));
    }
    if (!this.closed) await this.watchQa(this.records(environmentId));
  }

  private async watchQa(rows: WorkerWait[]) {
    const uniqueHosts = [...new Set(rows.flatMap(row => row.qa ? [row.qa.host] : []))];
    const supported = await Promise.all(uniqueHosts.map(async host =>
      await Promise.resolve().then(() => this.qaLeases.supports(host)).catch(() => false) ? host : null));
    if (this.closed) return;
    const hosts = new Set(supported.filter((host): host is string => host !== null));
    for (const [host, entry] of this.qaWatches) {
      if (hosts.has(host)) continue;
      entry.close();
      this.qaWatches.delete(host);
    }
    for (const host of hosts) {
      if (this.qaWatches.has(host)) continue;
      const retry = () => this.checkAt(Date.now() + 5000);
      try {
        const entry = { close: () => {} };
        const close = this.qaLeases.watch(host, () => void this.check(), () => {
          if (this.qaWatches.get(host) === entry) this.qaWatches.delete(host);
          retry();
        });
        if (close) {
          entry.close = close;
          this.qaWatches.set(host, entry);
        } else retry();
      } catch {
        retry();
      }
    }
  }

  private async continue(wait: WorkerWait, epoch: string, onDispatch?: () => void) {
    const { rpc, store } = this.chat;
    const recordKey = workerWaitKey(wait.environmentId, wait.threadId);
    const active = () => {
      const session = this.chat.session();
      return !this.closed && session?.epoch === epoch && session.environmentId === wait.environmentId &&
        rpc.runtime().environmentId === wait.environmentId &&
        store.get<WorkerWait>(recordKey)?.commandId === wait.commandId &&
        store.get<WorkerWait>(recordKey)?.phase === wait.phase;
    };
    if (!active()) return;
    const read = () => rpc.request("orchestration.getThreadProjection", { threadId: wait.threadId });
    const projection = await read();
    const reconcile = (value: ChatProjection) => {
      if (!active() || value.thread.id !== wait.threadId) return false;
      const run = value.runs.find(item => item.userMessageId === wait.commandId);
      if (!run) return false;
      // The native command already passed the gates. A later hold must not erase its receipt.
      const owner = workerOwner(this.chat, wait.environmentId, value.thread, wait.runId,
        wait.parentThreadId, true, value.runs);
      store.transaction(() => {
        if (owner?.dispatch === wait.dispatch)
          bindActingFor(store, { ...owner, runId: run.id, dispatch: wait.commandId,
            taskId: run.delegatedTaskId ?? owner.taskId, boundAt: undefined });
        store.set(recordKey, { ...wait, phase: "accepted" });
      });
      return true;
    };
    if (reconcile(projection)) {
      onDispatch?.();
      return;
    }
    const source = latestExecutedRun(projection.runs);
    const stopped = store.get(`stopped-run:${wait.runId}`) || store.get(`stop:${wait.originId}`) ||
      (wait.taskId && store.get(`stop:${wait.taskId}`)) ||
      store.get(`closed-worker:${wait.environmentId}:${wait.threadId}`) ||
      projection.turnItems.some(item => item.type === "run_interrupt_request" && item.runId === wait.runId);
    if (source?.id !== wait.runId || (terminalRunStatuses.has(source.status) && source.status !== "completed") ||
        (wait.qa && (wait.branch !== projection.thread.branch || wait.worktreePath !== projection.thread.worktreePath)) ||
        stopped || projection.thread.deletedAt ||
        projection.thread.archivedAt || projection.thread.settledAt || projection.thread.settledOverride === "settled") {
      if (active()) store.set(recordKey, { ...wait, phase: "retired" });
      return;
    }
    if (source.status !== "completed" || hasInput(projection)) return;
    const until = Date.parse(projection.thread.snoozedUntil ?? "");
    if (until > Date.now()) {
      this.checkAt(until);
      return;
    }
    const session = this.chat.session();
    if (!session || automationPaused(store, session) || this.owner(wait, projection)?.dispatch !== wait.dispatch) return;
    const available = wait.qa
      ? await this.qaAvailable(wait)
      : await this.checkoutAvailable(wait, projection, active);
    if (!available || !active() || automationPaused(store, session) ||
        this.owner(wait, projection)?.dispatch !== wait.dispatch) return;
    onDispatch?.();
    await this.chat.command({
      type: "message.dispatch", threadId: wait.threadId, senderThreadId: wait.parentThreadId,
      commandId: wait.commandId, messageId: wait.commandId,
      expectedIdleRun: { runId: wait.runId, branch: projection.thread.branch, worktreePath: projection.thread.worktreePath },
      text: `${wait.qa ? `The QA runner no longer holds the leases for simulator ${wait.qa.deviceId} and build cache ${wait.qa.cacheKey}.` :
        "The writer handed back your checkout."} Continue the remaining authorized assignment in this checkout. Keep its original scope, existing edits, stops, holds and approvals.`,
      attachments: [], dispatchMode: { type: "start_immediately" }, createdBy: "agent", creationSource: "server",
    });
    reconcile(await read());
  }

  private async qaAvailable(wait: QaWait) {
    if (!(await this.qaLeases.supports(wait.qa.host))) return false;
    const root = wait.worktreePath ?? (await this.chat.rpc.projectSnapshot())
      .find(project => project.id === wait.projectId)?.workspaceRoot;
    if (!root || await realpath(root).catch(() => null) !== wait.checkout) return false;
    return this.qaLeases.available(wait.qa);
  }

  private async checkoutAvailable(wait: CheckoutWait, projection: ChatProjection, active: () => boolean) {
    const { rpc, store } = this.chat;
    const [shell, writer] = await Promise.all([
      rpc.shellSnapshot(),
      rpc.request("orchestration.getThreadProjection", { threadId: wait.blockingThreadId }),
    ]);
    if (latestExecutedRun(writer.runs)?.id !== wait.blockingRunId) {
      if (active()) store.set(workerWaitKey(wait.environmentId, wait.threadId), { ...wait, phase: "waiting" });
      return false;
    }
    if (hasInput(writer)) return false;
    const roots = new Map(shell.projects.map(project => [project.id, project.workspaceRoot]));
    const root = roots.get(wait.projectId);
    if (!root || await realpath(projection.thread.worktreePath ?? root) !== wait.checkout) return false;
    const busy = await Promise.all(shell.threads.flatMap(thread => {
      if (thread.id === wait.threadId || thread.id === wait.parentThreadId ||
          (!thread.activeRunId && !thread.pendingRuntimeRequest && !thread.heldQueueCount && !thread.pendingBackgroundTasks?.length &&
            !["preparing", "starting", "running", "waiting", "queued"].includes(thread.activityRunStatus ?? thread.status)))
        return [];
      const path = thread.worktreePath ?? roots.get(thread.projectId);
      return path ? [realpath(path).then(cwd => cwd === wait.checkout,
        () => thread.projectId === wait.projectId)] : [];
    }));
    return !busy.some(Boolean);
  }
}
