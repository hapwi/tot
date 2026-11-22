// Uses T3's native automatic-settlement command and snapshot guard. No transcript or workspace deletion.
import { ownerRequestId, requestNextStep } from "../request-owner.ts";
import { createHash } from "node:crypto";
import type { Store } from "../store.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { taskRows, taskLifecycle } from "../task-lifecycle.ts";
import { userTaskAcceptance } from "../task-acceptance.ts";
import { isRecord } from "../shared/json.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import { pendingReconciliation } from "./requests.ts";
import type { ChatProjection } from "./contracts.ts";

const terminal = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function nativeSettlementState({
  thread,
  runs,
  runtimeRequests,
  subagents,
  providerThreads,
}: ChatProjection) {
  if (thread.archivedAt || thread.settledAt || thread.settledOverride === "settled")
    return "settled";
  if (
    thread.deletedAt ||
    !runs.length ||
    runs.some((run) => !terminal.has(run.status)) ||
    thread.pinnedAt ||
    thread.autoSettleDisabledAt ||
    thread.settledOverride ||
    (thread.snoozedAt &&
      (!thread.snoozedUntil || Date.parse(thread.snoozedUntil) > Date.now())) ||
    runtimeRequests.some((request) => request.status === "pending") ||
    subagents.some((child) => !terminal.has(child.status)) ||
    providerThreads.some((provider) => provider.pendingBackgroundTasks?.length)
  )
    return "deferred";
  return "ready";
}

export type ThreadSettlementReceipt = {
  fingerprint: string;
  phase: "settled" | "deferred";
  checkedAt: string;
  reason?: string;
};
type Child = {
  sessionId: string;
  environmentId: string;
  threadId: string;
  childThreadId: string;
  sourceWorkId: string;
  result?: unknown;
  resultRetainedAt?: string;
};

/** Only retained Tot-owned work is eligible. History stays durable; settled threads are not polled. */
export class PrivateThreadSettlement {
  pending = new Set<string>();
  flushing: Promise<void> | null = null;
  unsubscribe?: () => void;
  closed = false;
  readonly chat: T3ChatCoordinator;
  constructor(chat: T3ChatCoordinator) {
    this.chat = chat;
  }
  get store(): Store {
    return this.chat.store;
  }
  start() {
    this.unsubscribe = this.store.subscribe((table, key = "") => {
      if (table !== "settings") return;
      if (
        /^(chat-child-receipt:|task-user-acceptance:|task-lifecycle:|chat-background-result:)/.test(
          key,
        )
      )
        this.enqueue(key);
      if (key === `chat-session:${this.store.get("chat-background-session")}`)
        this.enqueue("background");
      if (key.startsWith("workers:"))
        this.enqueue(`task-user-acceptance:${ownerRequestId(this.store, key.slice(8))}`);
      if (key.startsWith("chat-retained-request:")) {
        const id = key.slice("chat-retained-request:".length);
        if (this.requestAddressed(id))
          this.enqueue(`task-user-acceptance:${ownerRequestId(this.store, id)}`);
      }
      if (/^(request-next:|task-then:)/.test(key)) {
        const id = key.slice(key.indexOf(":") + 1);
        if (this.taskDone(id)) this.enqueue(`task-user-acceptance:${id}`);
      }
    });
    for (const row of this.store.db
      .prepare(
        "SELECT key FROM settings WHERE key GLOB 'chat-child-receipt:*' OR key GLOB 'task-user-acceptance:*' OR key GLOB 'task-lifecycle:*'",
      )
      .all())
      this.enqueue(String(row.key));
    this.enqueue("background");
    for (const row of this.store.db
      .prepare(
        "SELECT json_extract(value, '$.workId') AS id FROM settings WHERE key GLOB 'chat-retained-request:*' AND json_extract(value, '$.retained') = 1 AND json_extract(value, '$.status') = 'addressed'",
      )
      .all()) {
      if (typeof row.id === "string" && this.store.get(`workers:${row.id}`, []).length)
        this.enqueue(`task-user-acceptance:${ownerRequestId(this.store, row.id)}`);
    }
  }
  close() {
    this.closed = true;
    this.unsubscribe?.();
  }
  enqueue(key: string) {
    if (this.closed) return;
    this.pending.add(key);
    queueMicrotask(() => {
      if (!this.closed) void this.flush();
    });
  }
  flush() {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      while (this.pending.size && !this.closed) {
        const key = this.pending.values().next().value!;
        this.pending.delete(key);
        try {
          // Subjects settle shared task state; process one owner before consuming the next.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          await this.subject(key);
        } catch {
          /* Native reconnects retry on the next relevant event or restart. */
        }
      }
    })().finally(() => {
      this.flushing = null;
      if (this.pending.size && !this.closed) queueMicrotask(() => void this.flush());
    });
    return this.flushing;
  }
  taskDone(id: string) {
    return (
      Boolean(userTaskAcceptance(this.store, id)) ||
      ["done", "shipped"].includes(taskLifecycle(this.store, id)?.status ?? "") ||
      this.requestAddressed(id)
    );
  }
  private requestAddressed(id: string) {
    const row = this.store.get(`chat-retained-request:${id}`);
    return row?.retained === true && row.status === "addressed" && !row.pendingWorkerDelivery;
  }
  taskClear(id: string) {
    const rows = taskRows(this.store, id);
    return (
      this.taskDone(id) &&
      !requestNextStep(this.store, id)?.then &&
      !rows.some((row) => {
        const request = this.store.get(`chat-retained-request:${row.id}`);
        return (
          (request?.retained && request.status !== "addressed") ||
          request?.pendingWorkerDelivery ||
          pendingReconciliation(this.store, row.id)
        );
      }) &&
      !continuationGate(this.store, id)
    );
  }
  async subject(key: string) {
    if (!this.chat.active()) return;
    const main = this.chat.session();
    if (!main) return;
    if (key.startsWith("task-user-acceptance:") || key.startsWith("task-lifecycle:")) {
      const id = key.slice(key.indexOf(":") + 1);
      if (!this.taskClear(id)) return;
      for (const row of taskRows(this.store, id))
        for (const worker of this.store.get(`workers:${row.id}`, [])) {
          if (
            worker.environmentId !== main.environmentId ||
            !terminal.has(worker.status) ||
            !worker.runId
          )
            continue;
          const clear = () =>
            this.taskClear(id) &&
            this.store
              .all("work")
              .every(
                (other) =>
                  !this.store
                    .get(`workers:${other.id}`, [])
                    .some(
                      (w) =>
                        w.environmentId === worker.environmentId && w.threadId === worker.threadId,
                    ) || this.taskClear(ownerRequestId(this.store, other.id)),
              );
          if (clear())
            // Settlements update the same task ownership and must not race another worker result.
            // react-doctor-disable-next-line react-doctor/async-await-in-loop
            await this.settle(
              worker.threadId,
              hash([
                id,
                worker.runId,
                this.store.get(`task-user-acceptance:${id}`),
                this.store.get(`task-lifecycle:${id}`),
              ]),
              clear,
              worker.runId,
              worker.projectId,
            );
        }
      return;
    }
    if (key.startsWith("chat-child-receipt:")) {
      const receipt = this.store.get<Child>(key),
        value = isRecord(receipt?.result) ? receipt.result.structuredContent : null;
      if (
        !receipt ||
        !receipt.resultRetainedAt ||
        receipt.environmentId !== main.environmentId ||
        !isRecord(value) ||
        value.status !== "completed" ||
        value.hasPendingChildRuns !== false ||
        value.hasPendingQuestion !== false
      )
        return;
      const clear = () =>
        JSON.stringify(this.store.get(key)) === JSON.stringify(receipt) &&
        !this.store.get(`stop:${receipt.sourceWorkId}`);
      if (clear())
        await this.settle(
          receipt.childThreadId,
          hash(receipt),
          clear,
          undefined,
          undefined,
          receipt.threadId,
          receipt.resultRetainedAt,
        );
      return;
    }
    // The former private coordination thread is settled once it is idle; nothing uses it now.
    const id = this.store.get("chat-background-session"),
      session = id ? this.store.get(`chat-session:${id}`) : null;
    const clear = () => {
      const current = id && this.store.get(`chat-session:${id}`);
      return Boolean(
        current &&
        current.environmentId === main.environmentId &&
        current.state === "idle" &&
        !current.activeRunId &&
        !current.activeInputId &&
        !this.store.db
          .prepare(
            "SELECT 1 FROM settings WHERE key GLOB 'chat-background-result:*' AND json_extract(value,'$.parentSessionId')=? AND json_extract(value,'$.parentEpoch')=? AND coalesce(json_extract(value,'$.delivered'),0)=0 LIMIT 1",
          )
          .get(main.id, main.epoch),
      );
    };
    if (session?.threadId && clear()) {
      const runs = this.store.db
        .prepare(
          "SELECT key FROM settings WHERE key GLOB ? AND json_extract(value,'$.status')='completed' ORDER BY rowid DESC LIMIT 1",
        )
        .get(`chat-run:${id}:*`);
      if (runs)
        await this.settle(
          session.threadId,
          hash([id, runs.key]),
          clear,
          String(runs.key).slice(`chat-run:${id}:`.length),
        );
    }
  }
  async settle(
    threadId: string,
    fingerprint: string,
    clear: () => boolean,
    expectedRun?: string,
    expectedProject?: string,
    expectedParent?: string,
    resultRetainedAt?: string,
  ) {
    const session = this.chat.session();
    if (!session || threadId === session.threadId || this.closed) return;
    const key = `chat-thread-settlement:${threadId}` as const,
      previous = this.store.get(key);
    if (previous?.phase === "settled" && previous.fingerprint === fingerprint) return;
    const save = (phase: ThreadSettlementReceipt["phase"], reason?: string) =>
      this.store.set(key, {
        fingerprint,
        phase,
        checkedAt: new Date().toISOString(),
        ...(reason ? { reason } : {}),
      });
    const projection = await this.chat.rpc.request("orchestration.getThreadProjection", {
        threadId,
      }),
      thread = projection.thread;
    if (
      (expectedProject && thread.projectId !== expectedProject) ||
      (expectedParent && thread.lineage.parentThreadId !== expectedParent) ||
      thread.id !== threadId ||
      (thread.projectId !== session.projectId && threadId.startsWith("tot-background:"))
    )
      return;
    if (!clear() || this.chat.session()?.environmentId !== session.environmentId || this.closed)
      return;
    const state = nativeSettlementState(projection);
    if (state === "settled") {
      save("settled");
      return;
    }
    const latest = projection.runs.toSorted((a, b) => b.ordinal - a.ordinal)[0];
    if (
      state !== "ready" ||
      !latest ||
      (resultRetainedAt &&
        (!latest.completedAt || Date.parse(latest.completedAt) > Date.parse(resultRetainedAt))) ||
      (expectedRun && latest.id !== expectedRun)
    ) {
      save("deferred", "Native work, a decision, snooze or keep-active control remains.");
      return;
    }
    if (!clear() || this.closed) return;
    await this.chat.command({
      type: "thread.auto-settle",
      commandId: `tot:auto-settle:${threadId}:${fingerprint.slice(0, 24)}:${hash(thread.updatedAt).slice(0, 12)}`,
      threadId,
      snapshotAt: thread.updatedAt,
      settledAt: new Date().toISOString(),
    });
    const after = await this.chat.rpc.request("orchestration.getThreadProjection", { threadId });
    save(
      after.thread.settledAt ||
        after.thread.archivedAt ||
        after.thread.settledOverride === "settled"
        ? "settled"
        : "deferred",
    );
  }
}
