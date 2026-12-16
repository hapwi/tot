import { ThreadSync } from "./sync.ts";
import type { ChatCommand, ChatThreadEvent } from "../../../../src/chat/contracts.ts";
import { applyOrchestrationV2ProjectionEvent, type Projection } from "./projection.ts";
import { mergeOlderHistoryIntoProjection } from "./history.ts";
import { ChatAcceptanceUnknown, ChatRpc } from "./rpc.ts";

export type ChatThreadState = {
  projection: Projection | null;
  sequence: number;
  status: "connecting" | "synchronizing" | "live" | "disconnected" | "closed";
  error: string | null;
  connected?: boolean;
  history: { cursor: string | null; hasMore: boolean; latestLocalTurnOrdinal: number | null };
};

/** A loaded conversation can stage sends while transport/history reconnects independently. */
export function canSendChatMessage(state: ChatThreadState) {
  return Boolean(state.projection && state.status !== "closed");
}

/** Snapshot and replay share one subscription, so there is no fetch/subscribe race. */
export class ChatThreadStore {
  private state: ChatThreadState = {
    projection: null,
    sequence: 0,
    status: "connecting",
    error: null,
    connected: false,
    history: { cursor: null, hasMore: false, latestLocalTurnOrdinal: null },
  };
  private listeners = new Set<() => void>();
  private readonly sync: ThreadSync;
  private readonly releaseConnection: () => void;
  private needsSnapshot = false;

  readonly threadId: string;
  readonly rpc: ChatRpc;
  constructor(threadId: string, rpc: ChatRpc) {
    this.threadId = threadId;
    this.rpc = rpc;
    this.releaseConnection =
      rpc.subscribeConnection?.((connected) => {
        if (this.state.status === "closed") return;
        const nextStatus =
          !connected && this.state.status === "live" ? ("disconnected" as const) : this.state.status;
        if (this.state.connected === connected && this.state.status === nextStatus) return;
        this.set({
          ...this.state,
          connected,
          status: nextStatus,
        });
      }) ?? (() => {});
    this.sync = new ThreadSync(rpc, {
      status: () => this.state.status,
      connect: (current, progress) => this.connect(current, progress),
      disconnected: (error) =>
        this.set({
          ...this.state,
          status:
            this.state.projection && this.rpc.isConnected() ? "synchronizing" : "disconnected",
          error: error.message,
        }),
    });
  }

  getState = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(next: ChatThreadState) {
    if (next === this.state) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  /** Also used by isolated replay checks; cursors are global and need not be contiguous for one thread. */
  receive = (item: ChatThreadEvent) => {
    const state = this.state;
    if (item.kind === "synchronized") {
      if (!state.projection) throw new Error("Tot synchronized without its conversation snapshot.");
      this.sync.synchronized();
      this.set({ ...state, status: "live", error: null });
      return;
    }
    const sequence = item.kind === "snapshot" ? item.snapshotSequence : item.sequence;
    if (!Number.isSafeInteger(sequence) || sequence < 0)
      throw new Error("Tot returned an invalid conversation cursor.");
    if (item.kind === "snapshot") {
      if (item.projection.thread.id !== this.threadId)
        throw new Error("Tot returned another conversation's snapshot.");
      const projection = item.projection as unknown as Projection;
      const restored = item.turnItemsOmitLocalVisible
        ? {
            ...projection,
            turnItems: [
              ...projection.visibleTurnItems
                .filter((row) => row.visibility === "local" || row.sourceThreadId === this.threadId)
                .map((row) => row.item),
              ...projection.turnItems,
            ],
          }
        : projection;
      this.needsSnapshot = false;
      this.set({
        ...state,
        projection: restored,
        sequence,
        status: "synchronizing",
        error: null,
        history: {
          cursor: item.historyCursor ?? null,
          hasMore: item.hasMoreHistory ?? false,
          latestLocalTurnOrdinal: item.latestLocalTurnOrdinal ?? null,
        },
      });
      return;
    }
    if (sequence <= state.sequence) return;
    if (!state.projection) throw new Error("Tot sent conversation updates before its snapshot.");
    const event = item.event;
    if (event.type === "thread.deleted") {
      this.stop();
      this.set({
        ...state,
        sequence,
        projection: null,
        status: "closed",
        error: "This conversation was deleted.",
      });
      return;
    }
    if (typeof event.threadId === "string" && event.threadId !== this.threadId)
      throw new Error("Tot returned another conversation's event.");
    const partial = state.history.hasMore || state.history.cursor !== null;
    const projection = applyOrchestrationV2ProjectionEvent(
      state.projection,
      event as Parameters<typeof applyOrchestrationV2ProjectionEvent>[1],
      partial
        ? { partialTimeline: true, latestLocalTurnOrdinal: state.history.latestLocalTurnOrdinal }
        : undefined,
    );
    const ordinal =
      event.type === "turn-item.updated" &&
      event.payload &&
      typeof event.payload === "object" &&
      "ordinal" in event.payload
        ? event.payload.ordinal
        : null;
    this.set({
      ...state,
      projection,
      sequence,
      history:
        partial && typeof ordinal === "number"
          ? {
              ...state.history,
              latestLocalTurnOrdinal: Math.max(state.history.latestLocalTurnOrdinal ?? 0, ordinal),
            }
          : state.history,
    });
  };

  start() {
    this.sync.start();
  }
  reconnect = () => this.sync.reconnect();
  resume = () => this.sync.resume();
  offline = () => this.sync.offline();

  private connect(current: () => boolean, progress: () => void) {
    this.set({
      ...this.state,
      status: this.state.projection ? "synchronizing" : "connecting",
      error: null,
    });
    // Paint cold worker history without waiting for ticket + upgrade + stream RPC.
    // The stream still owns its initial snapshot and all subsequent updates.
    if (!this.state.projection && this.rpc.initialSnapshot) {
      void this.rpc
        .initialSnapshot(this.threadId)
        .then((snapshot) => {
          if (!snapshot || !current() || this.state.projection) return;
          this.receive({ ...snapshot, kind: "snapshot" });
        })
        .catch(() => {}); // Unavailable HTTP falls back to the existing socket path.
    }
    const stream = this.rpc.subscribe(
      "orchestration.subscribeThread",
      {
        threadId: this.threadId,
        ...(this.state.projection && !this.needsSnapshot
          ? { afterSequence: this.state.sequence }
          : {}),
        requestCompletionMarker: true,
        acceptBoundedSnapshot: true,
        acceptCompactTurnItems: true,
      },
      (item) => {
        if (!current()) return;
        if (item.kind !== "synchronized") progress();
        try {
          this.receive(item);
        } catch (error) {
          // Replaying the same broken event would only repeat the failure.
          // Replace it with a fresh bounded snapshot on this same connection.
          this.needsSnapshot = true;
          throw error;
        }
      },
    );
    return stream;
  }

  dispatch(command: ChatCommand) {
    if (
      this.state.status !== "live" &&
      !(command.type === "message.dispatch" && canSendChatMessage(this.state))
    )
      return Promise.reject(new Error("Wait for Tot to reconnect before sending."));
    if (command.threadId !== this.threadId)
      return Promise.reject(new Error("The command belongs to another conversation."));
    return this.rpc
      .request("orchestration.dispatchCommand", command, { mutation: true })
      .catch((error) => {
        // A slow command receipt does not prove that the event stream failed. Keep an active
        // stream when its liveness probe succeeds; the saved receipt is reconciled separately.
        // A frozen connection still retires through the normal liveness path, without resending.
        if (error instanceof ChatAcceptanceUnknown) void this.resume();
        throw error;
      });
  }

  prependHistory(
    cursor: string,
    page: {
      items: Projection["visibleTurnItems"];
      nextCursor: string | null;
      hasMoreHistory: boolean;
    },
  ) {
    const state = this.state;
    if (!state.projection || state.history.cursor !== cursor) return;
    this.set({
      ...state,
      projection: mergeOlderHistoryIntoProjection(state.projection, page.items),
      history: { ...state.history, cursor: page.nextCursor, hasMore: page.hasMoreHistory },
    });
  }

  stop() {
    this.sync.stop();
  }

  close() {
    this.releaseConnection();
    this.stop();
    this.rpc.close();
    this.set({ ...this.state, status: "closed" });
  }
}
