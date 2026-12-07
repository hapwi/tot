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

export type CheckoutWait = {
  environmentId: string;
  projectId: string;
  parentThreadId: string;
  threadId: string;
  runId: string;
  blockingThreadId: string;
  blockingRunId: string;
  originId: string;
  taskId?: string;
  dispatch: string;
  checkout: string;
  commandId: string;
  phase: "waiting" | "released" | "accepted" | "retired";
};

export const projectCheckoutWaitPrefix = "project-checkout-wait:";
const prefix = projectCheckoutWaitPrefix;
const key = (environmentId: string, threadId: string) => `${prefix}${environmentId}:${threadId}`;
type Worker = Pick<ChatProjection["thread"],
  "id" | "latestRunId" | "projectId" | "lineage">;

export function checkoutWait(store: Pick<Store, "get">, environmentId: string | undefined, thread: Worker) {
  if (!environmentId || !thread.latestRunId) return;
  const wait = store.get<CheckoutWait>(key(environmentId, thread.id));
  if ((wait?.phase === "waiting" || wait?.phase === "released") && wait.runId === thread.latestRunId &&
      wait.projectId === thread.projectId && wait.parentThreadId === thread.lineage.parentThreadId &&
      !store.get(`stopped-run:${wait.runId}`) && !store.get(`stop:${wait.originId}`) &&
      !store.get(`closed-worker:${environmentId}:${thread.id}`)) return wait;
}

function hasInput(projection: ChatProjection) {
  return projection.runs.some(run => !terminalRunStatuses.has(run.status)) ||
    projection.runtimeRequests.some(request => request.status === "pending");
}

export class ProjectCheckoutWaits {
  private checking: Promise<void> | null = null;
  private changed = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private retryAt = Infinity;
  private closed = false;
  private readonly chat: T3ChatCoordinator;
  constructor(chat: T3ChatCoordinator) {
    this.chat = chat;
  }

  close() {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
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
    return (this.chat.store.statement("SELECT value FROM settings WHERE key GLOB 'project-checkout-wait:*' ORDER BY rowid").all())
      .map(row => JSON.parse(String(row.value)) as CheckoutWait)
      .filter(row => row.environmentId === environmentId &&
        (row.phase === "waiting" || row.phase === "released"));
  }

  private owner(wait: Pick<CheckoutWait, "environmentId" | "parentThreadId" | "runId">,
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
    const recordKey = key(environmentId, threadId);
    const requested = { environmentId, projectId: parent.projectId, parentThreadId: parent.id,
      threadId, runId, blockingThreadId, blockingRunId };
    const same = (saved: CheckoutWait | null) => saved && Object.entries(requested)
      .every(([field, value]) => saved[field as keyof CheckoutWait] === value);
    const current = () => {
      assertCurrent();
      if (this.chat.session()?.epoch !== session.epoch || rpc.runtime().environmentId !== environmentId)
        throw new Error("The project host changed.");
    };
    const existing = store.get<CheckoutWait>(recordKey);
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
    const before = store.get<CheckoutWait>(recordKey);
    if (action === "wait") {
      if (same(before)) return { threadId, runId, status: before!.phase };
      if (before?.runId === runId && before.phase === "released")
        throw new Error("This run already has a checkout continuation in progress.");
      const commandId = `tot-checkout-continue:${createHash("sha256").update(JSON.stringify(requested)).digest("hex")}`;
      store.set(recordKey, { ...requested, originId: owner.originId, dispatch: owner.dispatch,
        taskId: latestExecutedRun(subject.runs)?.delegatedTaskId ?? owner.taskId,
        checkout, commandId, phase: "waiting" } satisfies CheckoutWait);
      return { threadId, runId, status: "waiting" };
    }
    if (!same(before) || before?.checkout !== checkout || before.dispatch !== owner.dispatch || hasInput(blocker))
      throw new Error("Wait for the exact writer to finish and hand back the checkout.");
    if (this.records(environmentId).some(wait => wait.threadId !== threadId &&
        wait.checkout === checkout && wait.phase === "released"))
      throw new Error("This checkout already has a continuation in progress.");
    const released = { ...before, phase: "released" } as const;
    store.set(recordKey, released);
    void this.check();
    return { threadId, runId, status: "released" };
  }

  check(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.checking) {
      this.changed = true;
      return this.checking;
    }
    const sweep = async () => {
      do {
        this.changed = false;
        await this.sweep();
      } while (this.changed && !this.closed);
    };
    this.checking = sweep().finally(() => { this.checking = null; });
    return this.checking;
  }

  private async sweep() {
    const session = this.chat.session();
    if (!session) return;
    const { environmentId } = session;
    const rows = this.records(environmentId).filter(wait => wait.phase === "released");
    for (const wait of rows) {
      // Reconcile one exclusive checkout handoff before inspecting another.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      await this.continue(wait, session.epoch).catch(() => this.checkAt(Date.now() + 5000));
    }
  }

  private async continue(wait: CheckoutWait, epoch: string) {
    const { rpc, store } = this.chat;
    const recordKey = key(wait.environmentId, wait.threadId);
    const active = () => {
      const session = this.chat.session();
      return !this.closed && session?.epoch === epoch && session.environmentId === wait.environmentId &&
        rpc.runtime().environmentId === wait.environmentId &&
        store.get<CheckoutWait>(recordKey)?.commandId === wait.commandId &&
        store.get<CheckoutWait>(recordKey)?.phase === "released";
    };
    if (!active()) return;
    const read = () => rpc.request("orchestration.getThreadProjection", { threadId: wait.threadId });
    const projection = await read();
    const reconcile = (value: ChatProjection) => {
      if (!active() || value.thread.id !== wait.threadId) return false;
      const run = value.runs.find(item => item.userMessageId === wait.commandId);
      if (!run) return false;
      const owner = this.owner(wait, value);
      store.transaction(() => {
        if (owner?.dispatch === wait.dispatch)
          bindActingFor(store, { ...owner, runId: run.id, dispatch: wait.commandId,
            taskId: run.delegatedTaskId ?? owner.taskId, boundAt: undefined });
        store.set(recordKey, { ...wait, phase: "accepted" });
      });
      return true;
    };
    if (reconcile(projection)) return;
    const source = latestExecutedRun(projection.runs);
    const stopped = store.get(`stopped-run:${wait.runId}`) || store.get(`stop:${wait.originId}`) ||
      (wait.taskId && store.get(`stop:${wait.taskId}`)) ||
      projection.turnItems.some(item => item.type === "run_interrupt_request" && item.runId === wait.runId);
    if (source?.id !== wait.runId || stopped || projection.thread.deletedAt ||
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
    const [shell, writer] = await Promise.all([
      rpc.shellSnapshot(),
      rpc.request("orchestration.getThreadProjection", { threadId: wait.blockingThreadId }),
    ]);
    if (latestExecutedRun(writer.runs)?.id !== wait.blockingRunId) {
      if (active()) store.set(recordKey, { ...wait, phase: "waiting" });
      return;
    }
    if (hasInput(writer)) return;
    const roots = new Map(shell.projects.map(project => [project.id, project.workspaceRoot]));
    const root = roots.get(wait.projectId);
    if (!root || await realpath(projection.thread.worktreePath ?? root) !== wait.checkout) return;
    const busy = await Promise.all(shell.threads.flatMap(thread => {
      if (thread.id === wait.threadId || thread.id === wait.parentThreadId ||
          (!thread.activeRunId && !thread.pendingRuntimeRequest && !thread.heldQueueCount && !thread.pendingBackgroundTasks?.length &&
            !["preparing", "starting", "running", "waiting", "queued"].includes(thread.activityRunStatus ?? thread.status)))
        return [];
      const path = thread.worktreePath ?? roots.get(thread.projectId);
      return path ? [realpath(path).then(cwd => cwd === wait.checkout,
        () => thread.projectId === wait.projectId)] : [];
    }));
    const session = this.chat.session();
    if (busy.some(Boolean) || !session || !active() || automationPaused(store, session) ||
        this.owner(wait, projection)?.dispatch !== wait.dispatch) return;
    await this.chat.command({
      type: "message.dispatch", threadId: wait.threadId, senderThreadId: wait.parentThreadId,
      commandId: wait.commandId, messageId: wait.commandId,
      expectedIdleRun: { runId: wait.runId, branch: projection.thread.branch, worktreePath: projection.thread.worktreePath },
      text: "The writer handed back your checkout. Continue the remaining authorized assignment in this checkout. Keep its original scope, existing edits, stops, holds and approvals.",
      attachments: [], dispatchMode: { type: "start_immediately" }, createdBy: "agent", creationSource: "server",
    });
    reconcile(await read());
  }
}
