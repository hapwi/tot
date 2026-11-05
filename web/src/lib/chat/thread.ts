import type { ChatCommand, ChatThreadEvent } from "../../../../src/chat/contracts.ts";
import { applyOrchestrationV2ProjectionEvent, type Projection } from "./projection.ts";
import { mergeOlderHistoryIntoProjection } from "./history.ts";
import { ChatAcceptanceUnknown, ChatAccessRequired, ChatRpc } from "./rpc.ts";

export type ChatThreadState = {
  projection: Projection | null;
  sequence: number;
  status: "connecting" | "synchronizing" | "live" | "disconnected" | "closed";
  error: string | null;
  history: { cursor: string | null; hasMore: boolean; latestLocalTurnOrdinal: number | null };
};

/** Snapshot and replay share one subscription, so there is no fetch/subscribe race. */
export class ChatThreadStore {
  private state: ChatThreadState = {
    projection: null,
    sequence: 0,
    status: "connecting",
    error: null,
    history: { cursor: null, hasMore: false, latestLocalTurnOrdinal: null },
  };
  private listeners = new Set<() => void>();
  private active = false;
  private generation = 0;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private synchronizationTimer: ReturnType<typeof setTimeout> | undefined;
  private stream: { cancel: () => void } | undefined;

  readonly threadId: string;
  readonly rpc: ChatRpc;
  constructor(threadId: string, rpc: ChatRpc) {
    this.threadId = threadId;
    this.rpc = rpc;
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
      clearTimeout(this.synchronizationTimer);
      this.failures = 0;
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
    if (this.active) return;
    this.active = true;
    this.connect();
  }

  reconnect = () => {
    if (!this.active) return;
    this.generation++;
    clearTimeout(this.timer);
    clearTimeout(this.synchronizationTimer);
    this.stream?.cancel();
    this.rpc.reset();
    this.connect();
  };

  resume = async () => {
    if (!this.active) return;
    // Startup pageshow and repeated wake events must share the bounded sync attempt.
    if (this.state.status === "connecting" || this.state.status === "synchronizing") return;
    const generation = this.generation;
    if (this.state.status === "live" && await this.rpc.checkConnection()) return;
    if (this.active && generation === this.generation) this.reconnect();
  };

  offline = () => {
    if (!this.active) return;
    this.generation++;
    clearTimeout(this.timer);
    clearTimeout(this.synchronizationTimer);
    this.stream?.cancel();
    this.rpc.reset();
    this.set({ ...this.state, status: "disconnected", error: "You are offline. Waiting for the network to return." });
  };

  private connect() {
    if (!this.active) return;
    const generation = ++this.generation;
    clearTimeout(this.synchronizationTimer);
    // A PWA can retain an OPEN socket that never delivers its snapshot/replay after sleep.
    // Streaming requests have no RPC deadline, so bound synchronization separately.
    this.synchronizationTimer = setTimeout(() => {
      if (this.active && generation === this.generation) this.reconnect();
    }, 15000);
    this.set({
      ...this.state,
      status: this.state.projection ? "synchronizing" : "connecting",
      error: null,
    });
    // Paint cold worker history without waiting for ticket + upgrade + stream RPC.
    // The stream still owns its initial snapshot and all subsequent updates.
    if (!this.state.projection && this.rpc.initialSnapshot) {
      void this.rpc.initialSnapshot(this.threadId).then(snapshot => {
        if (!snapshot || !this.active || generation !== this.generation || this.state.projection) return;
        this.receive({ ...snapshot, kind: "snapshot" });
      }).catch(() => {}); // Unavailable HTTP falls back to the existing socket path.
    }
    const stream = this.rpc.subscribe(
      "orchestration.subscribeThread",
      {
        threadId: this.threadId,
        ...(this.state.projection ? { afterSequence: this.state.sequence } : {}),
        requestCompletionMarker: true,
        acceptBoundedSnapshot: true,
        acceptCompactTurnItems: true,
      },
      (item) => {
        if (this.active && generation === this.generation) this.receive(item);
      },
    );
    this.stream = stream;
    void stream.done.then(
      () => this.disconnected(generation, new Error("The conversation stream ended.")),
      (error: Error) => this.disconnected(generation, error),
    );
  }

  private disconnected(generation: number, error: Error) {
    if (!this.active || generation !== this.generation) return;
    clearTimeout(this.synchronizationTimer);
    this.set({ ...this.state, status: "disconnected", error: error.message });
    if (error instanceof ChatAccessRequired) return;
    this.timer = setTimeout(
      () => this.connect(),
      Math.min(15000, 500 * 2 ** Math.min(this.failures++, 5)),
    );
  }

  dispatch(command: ChatCommand) {
    if (this.state.status !== "live")
      return Promise.reject(new Error("Wait for Tot to reconnect before sending."));
    if (command.threadId !== this.threadId)
      return Promise.reject(new Error("The command belongs to another conversation."));
    return this.rpc
      .request("orchestration.dispatchCommand", command, { mutation: true })
      .catch((error) => {
        // Retire the stalled transport and observe the saved command on a fresh subscription.
        // Reconnecting never replays a mutation.
        if (error instanceof ChatAcceptanceUnknown) this.reconnect();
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
    this.active = false;
    this.generation++;
    clearTimeout(this.timer);
    clearTimeout(this.synchronizationTimer);
    this.stream?.cancel();
    this.stream = undefined;
  }

  close() {
    this.stop();
    this.rpc.close();
    this.set({ ...this.state, status: "closed" });
  }
}
