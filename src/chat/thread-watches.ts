// Adapted from T3 Home's watch/report flow (MIT), pingdotgg/t3code#15975.
// Tot persists both observations and in-flight batches on its host, without a renderer broker.
import { createHash } from "node:crypto";
import type { Store } from "../store.ts";
import type { ChatMethods } from "../shared/chat-contracts.ts";
import type { McpTool } from "../shared/worker-mcp.ts";

type Snapshot = Extract<
  ChatMethods["orchestration.subscribeShell"]["event"],
  { kind: "snapshot" }
>["snapshot"];
export type WatchedThread = Snapshot["threads"][number];
export type WatchThread = Pick<
  WatchedThread,
  | "id"
  | "projectId"
  | "title"
  | "latestRunId"
  | "status"
  | "pendingRuntimeRequest"
  | "latestVisibleMessage"
  | "lastError"
>;
export type WatchOwner = { id: string; epoch: string; threadId: string; environmentId: string };
type Observation = { runId: string | null; status: string; requestId: string | null };
export type WatchEvent = Observation & {
  hostId?: string;
  hostLabel?: string;
  id: string;
  threadId: string;
  environmentId: string;
  projectId: string;
  title: string;
  kind: "completed" | "failed" | "interrupted" | "question" | "approval";
  preview: string;
};
export type WatchBatch = { id: string; events: WatchEvent[] };
export type ThreadWatchState = {
  owner: WatchOwner;
  all: boolean;
  excluded: string[];
  threads: Record<string, Observation | null>;
  since?: Record<string, number>;
  pending: WatchEvent[];
  batch: WatchBatch | null;
  initialized: boolean;
  cursor?: number;
  error: string | null;
};
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const sameOwner = (a: WatchOwner | null, b: WatchOwner) => Boolean(a && digest(a) === digest(b));
const observed = (thread: WatchThread): Observation => ({
  runId: thread.latestRunId,
  status: thread.status,
  requestId: thread.pendingRuntimeRequest?.id ?? null,
});

export const threadWatchTools: McpTool[] = [
  {
    name: "tot_thread_watch",
    description:
      "Watch or unwatch visible project threads on this or an explicitly paired Tot host. Choose hostId from tot_hosts, or omit for local. watch_all watches existing/future threads on that host. Unscoped read includes peer watch status; unscoped unwatch_all revokes all local/peer watches and pending reports. History is a baseline. Host-owned watches survive closing the desktop and host restarts; peers reconnect with saved cursors and exact report receipts. Assigned jobs retain their automatic task-report path. Watching never resumes, approves, completes or launches work. A peer disconnect never resets the main conversation.",
    inputSchema: {
      type: "object",
      properties: {
        action: { enum: ["read", "watch", "unwatch", "watch_all", "unwatch_all"] },
        threadId: { type: "string" },
        environmentId: { type: "string" },
        hostId: {
          type: "string",
          description: "local or an exact paired hostId from tot_hosts. Omit for this host.",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "tot_thread_organize",
    description:
      "Rename, pin, snooze, settle, archive or mark an exact Tot project thread unread on this host. Changes presentation only, never task completion, deletion or execution. Requires the live coordinator's selected access mode, default interaction mode and current task scope. Keep active work visible; use Tot's task/agent controls for execution. Renaming changes only title, never folders or branches.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          enum: [
            "rename",
            "pin",
            "unpin",
            "snooze",
            "unsnooze",
            "settle",
            "unsettle",
            "archive",
            "unarchive",
            "mark_unread",
          ],
        },
        threadId: { type: "string" },
        environmentId: { type: "string" },
        title: { type: "string", minLength: 1, maxLength: 200 },
        snoozedUntil: { type: "string" },
        clientRequestId: { type: "string", minLength: 1, maxLength: 200 },
      },
      required: ["action", "threadId", "clientRequestId"],
      additionalProperties: false,
    },
  },
];

/** Storage and transition logic is transport-independent; callbacks always recheck the owner. */
export class ThreadWatches<T extends WatchThread = WatchedThread> {
  readonly store: Store;
  readonly current: () => WatchOwner | null;
  readonly visible: (thread: T) => boolean;
  readonly managed: (thread: T) => boolean;
  readonly namespace: string;
  readonly attribution: Pick<WatchEvent, "hostId" | "hostLabel">;
  constructor(
    store: Store,
    current: () => WatchOwner | null,
    visible: (thread: T) => boolean,
    managed: (thread: T) => boolean,
    namespace = "",
    attribution: Pick<WatchEvent, "hostId" | "hostLabel"> = {},
  ) {
    this.store = store;
    this.current = current;
    this.visible = visible;
    this.managed = managed;
    this.namespace = namespace;
    this.attribution = attribution;
  }
  key(owner: WatchOwner) {
    return `chat-thread-watches:${owner.id}${this.namespace ? `:${this.namespace}` : ""}` as const;
  }
  state(owner: WatchOwner): ThreadWatchState {
    const saved = this.store.get(this.key(owner));
    if (saved && sameOwner(saved.owner, owner)) {
      Object.setPrototypeOf(saved.threads, null);
      if (saved.since) Object.setPrototypeOf(saved.since, null);
      return saved;
    }
    return {
      owner,
      all: false,
      excluded: [],
      threads: Object.create(null),
      pending: [],
      batch: null,
      initialized: false,
      error: null,
    };
  }
  save(owner: WatchOwner, state: ThreadWatchState) {
    if (!sameOwner(this.current(), owner))
      throw new Error(
        "The Tot watch owner changed. No later conversation inherited these watches.",
      );
    this.store.set(this.key(owner), state);
  }
  view(owner: WatchOwner) {
    const state = this.state(owner);
    const ids = Object.keys(state.threads);
    return {
      environmentId: owner.environmentId,
      all: state.all,
      threadIds: ids.slice(0, 100),
      threadCount: ids.length,
      excludedThreadIds: state.excluded.slice(0, 100),
      pendingReports: state.pending.length + (state.batch?.events.length ?? 0),
      error: state.error,
    };
  }
  configure(
    owner: WatchOwner,
    action: string,
    threadId?: string,
    snapshot?: { threads: T[]; snapshotSequence: number },
  ) {
    const state = this.state(owner);
    if (action === "read") return this.view(owner);
    if (action === "unwatch_all") {
      // Revoke before a concurrently resolving delivery/stream callback can persist anything.
      this.save(owner, {
        ...state,
        all: false,
        excluded: [],
        threads: {},
        since: {},
        pending: [],
        batch: null,
        error: null,
      });
      return this.view(owner);
    }
    if (action === "unwatch") {
      if (!threadId) throw new Error("Choose an exact thread to unwatch.");
      delete state.threads[threadId];
      if (state.since) delete state.since[threadId];
      if (!state.excluded.includes(threadId)) state.excluded.push(threadId);
      // Never rewrite an in-flight batch's payload or ID after uncertain acceptance.
      state.pending = state.pending.filter((event) => event.threadId !== threadId);
      this.save(owner, state);
      return this.view(owner);
    }
    if (!snapshot || !["watch", "watch_all"].includes(action))
      throw new Error("Read a current Tot thread snapshot before adding a watch.");
    if (!state.all && !Object.keys(state.threads).length) state.cursor = snapshot.snapshotSequence;
    const since: Record<string, number> = (state.since ??= Object.create(null));
    const candidates = snapshot.threads.filter((thread) => this.visible(thread));
    if (action === "watch") {
      const thread = candidates.find((thread) => thread.id === threadId);
      if (!thread) throw new Error("Choose a visible project thread on this Tot host.");
      state.excluded = state.excluded.filter((id) => id !== thread.id);
      // Repeating watch must not advance the baseline past an unseen result.
      if (!(thread.id in state.threads)) {
        state.threads[thread.id] = observed(thread);
        since[thread.id] = snapshot.snapshotSequence;
      }
    } else {
      state.all = true;
      state.excluded = [];
      for (const thread of candidates)
        if (!(thread.id in state.threads)) {
          state.threads[thread.id] = observed(thread);
          since[thread.id] = snapshot.snapshotSequence;
        }
    }
    state.initialized = true;
    state.error = null;
    this.save(owner, state);
    return this.view(owner);
  }
  observe(owner: WatchOwner, threads: T[], sequence?: number) {
    if (!sameOwner(this.current(), owner)) return;
    const state = this.state(owner);
    if (
      sequence !== undefined &&
      (!Number.isSafeInteger(sequence) || sequence < 0 || sequence <= (state.cursor ?? -1))
    )
      return;
    const before = digest(state);
    if (sequence !== undefined) state.cursor = sequence;
    const excluded = new Set(state.excluded);
    for (const thread of threads) {
      if (!this.visible(thread) || excluded.has(thread.id)) continue;
      const known = thread.id in state.threads;
      if (!known && !state.all) continue;
      if (sequence !== undefined && sequence <= (state.since?.[thread.id] ?? -1)) continue;
      const previous = state.threads[thread.id];
      const next = observed(thread);
      state.threads[thread.id] = next;
      if (
        (!known && !state.initialized) ||
        digest(previous ?? null) === digest(next) ||
        this.managed(thread)
      )
        continue;
      const request = thread.pendingRuntimeRequest;
      const newRequest = request && request.id !== previous?.requestId;
      const kind = newRequest
        ? request.kind === "user_input"
          ? "question"
          : "approval"
        : ["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(
              next.status,
            ) &&
            next.runId &&
            (next.runId !== previous?.runId || next.status !== previous?.status)
          ? next.status === "completed"
            ? "completed"
            : next.status === "failed"
              ? "failed"
              : "interrupted"
          : null;
      if (!kind) continue;
      const id = digest([this.namespace, owner.epoch, thread.id, next, kind]);
      if (
        state.pending.some((event) => event.id === id) ||
        state.batch?.events.some((event) => event.id === id)
      )
        continue;
      state.pending.push({
        ...this.attribution,
        ...next,
        id,
        environmentId: owner.environmentId,
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title.slice(0, 200),
        kind,
        preview: (thread.lastError || thread.latestVisibleMessage?.text || "").slice(0, 1000),
      });
    }
    state.initialized = true;
    state.error = null;
    if (digest(state) !== before) this.save(owner, state);
  }
  async flush(owner: WatchOwner, deliver: (batch: WatchBatch) => Promise<boolean>) {
    if (!sameOwner(this.current(), owner)) return;
    const state = this.state(owner);
    const batch =
      state.batch ??
      (state.pending.length
        ? {
            id: digest([this.namespace, owner, state.pending.slice(0, 8).map((event) => event.id)]),
            events: state.pending.slice(0, 8),
          }
        : null);
    if (!batch) return;
    if (!state.batch)
      this.save(owner, { ...state, batch, pending: state.pending.slice(batch.events.length) });
    try {
      const accepted = await deliver(batch);
      if (!sameOwner(this.current(), owner)) return;
      const latest = this.state(owner);
      // Unwatch/reset can revoke a batch while its exact old command is in flight.
      if (latest.batch?.id !== batch.id) return;
      this.save(owner, { ...latest, batch: accepted ? null : batch, error: null });
    } catch {
      if (!sameOwner(this.current(), owner)) return;
      const latest = this.state(owner);
      if (latest.batch?.id === batch.id)
        this.save(owner, {
          ...latest,
          error: "A thread report could not be delivered. Its exact receipt is saved for retry.",
        });
    }
  }
}
