import { ChatSession } from "./chat/session.ts";
import { ChatRpc } from "./chat/rpc.ts";
import {
  nativeThreadSnapshotStore,
  type NativeThreadSnapshotStore,
} from "./native-thread-snapshots.ts";

/** Keep recent native conversations warm, as T3's shared thread store does (MIT).
 * Each viewer owns its transport: reconnecting it must never reset Tot's main chat socket.
 */
export class NativeThreadSessions {
  private entries = new Map<
    string,
    {
      session: ChatSession;
      readers: number;
      streaming: number;
      unsubscribe: () => void;
      saveTimer?: ReturnType<typeof setTimeout>;
    }
  >();
  private create: (environmentId: string, threadId: string) => ChatSession;
  private limit: number;
  private snapshots?: NativeThreadSnapshotStore;
  constructor(
    create: (environmentId: string, threadId: string) => ChatSession,
    limit = 6,
    snapshots?: NativeThreadSnapshotStore,
  ) {
    this.create = create;
    this.limit = limit;
    this.snapshots = snapshots;
  }
  get(environmentId: string, threadId: string, start = true) {
    const key = JSON.stringify([environmentId, threadId]);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { session: this.create(environmentId, threadId), readers: 0, streaming: 0, unsubscribe: () => {} };
      const current = entry;
      let saved: unknown;
      current.unsubscribe = current.session.subscribe(() => {
        const state = current.session.getState();
        if (state.status === "closed") {
          clearTimeout(current.saveTimer);
          void this.snapshots?.remove?.(key).catch(() => {});
        }
        if (
          this.snapshots &&
          state.status === "live" &&
          state.projection &&
          saved !== state.projection &&
          !current.saveTimer
        ) {
          current.saveTimer = setTimeout(() => {
            current.saveTimer = undefined;
            const latest = current.session.getState();
            if (
              !latest.projection ||
              latest.status === "closed" ||
              this.entries.get(key) !== current
            )
              return;
            saved = latest.projection;
            void this.snapshots
              ?.save(key, {
                projection: latest.projection,
                sequence: latest.sequence,
                history: latest.history,
              })
              .catch(() => {});
          }, 250);
        }
        // Hover warms one bounded snapshot, then stops the subscription until a viewer mounts.
        if (!current.streaming && current.session.getState().status === "live")
          current.session.thread.stop();
      });
      this.entries.set(key, entry);
      if (this.snapshots)
        void this.snapshots
          .load(key)
          .then((snapshot) => {
            if (
              this.entries.get(key) !== current ||
              !snapshot ||
              current.session.getState().projection ||
              snapshot.projection?.thread.id !== threadId ||
              !Number.isSafeInteger(snapshot.sequence) ||
              snapshot.sequence < 0
            )
              return;
            current.session.thread.receive({
              kind: "snapshot",
              projection: snapshot.projection,
              snapshotSequence: snapshot.sequence,
              historyCursor: snapshot.history.cursor,
              hasMoreHistory: snapshot.history.hasMore,
              latestLocalTurnOrdinal: snapshot.history.latestLocalTurnOrdinal,
            } as never);
          })
          .catch(() => {});
    } else {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    if (start) entry.session.thread.start();
    this.trim(key);
    return entry.session;
  }
  warm(environmentId: string, threadId: string) {
    const entry = this.entries.get(JSON.stringify([environmentId, threadId]));
    if (!entry?.session.getState().projection) this.get(environmentId, threadId);
  }
  retain(environmentId: string, threadId: string, stream = true) {
    const key = JSON.stringify([environmentId, threadId]);
    const entry = this.entries.get(key);
    if (!entry) return () => {};
    entry.readers++;
    if (stream) {
      entry.streaming++;
      entry.session.thread.start();
    }
    return () => {
      entry.readers--;
      if (stream && --entry.streaming === 0) entry.session.thread.stop();
      this.trim();
    };
  }
  private trim(protectedKey?: string) {
    while (this.entries.size > this.limit) {
      const candidate = [...this.entries].find(
        ([key, value]) => key !== protectedKey && !value.readers,
      );
      if (!candidate) break;
      this.entries.delete(candidate[0]);
      clearTimeout(candidate[1].saveTimer);
      candidate[1].unsubscribe();
      candidate[1].session.close();
    }
  }
  close() {
    for (const entry of this.entries.values()) {
      clearTimeout(entry.saveTimer);
      entry.unsubscribe();
      entry.session.close();
    }
    this.entries.clear();
  }
}

export const nativeThreadSessions = new NativeThreadSessions(
  (environmentId, threadId) =>
    new ChatSession(
      environmentId,
      threadId,
      new ChatRpc({ origin: location.origin, environmentId, initialHistory: true }),
      localStorage,
    ),
  6,
  nativeThreadSnapshotStore(),
);
