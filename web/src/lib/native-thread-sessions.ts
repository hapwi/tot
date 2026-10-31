import { ChatSession } from "./chat/session.ts";
import { ChatRpc } from "./chat/rpc.ts";
import { nativeThreadSnapshotStore, type NativeThreadSnapshotStore } from "./native-thread-snapshots.ts";

/** Keep recent native conversations warm, as T3's shared thread store does (MIT).
 * Each viewer owns its transport: reconnecting it must never reset Tot's main chat socket.
 */
export class NativeThreadSessions {
  private entries = new Map<string, { session: ChatSession; readers: number; unsubscribe: () => void; loading: boolean }>();
  private create: (environmentId: string, threadId: string) => ChatSession;
  private limit: number;
  private snapshots?: NativeThreadSnapshotStore;
  constructor(create: (environmentId: string, threadId: string) => ChatSession, limit = 6, snapshots?: NativeThreadSnapshotStore) {
    this.create = create;
    this.limit = limit;
    this.snapshots = snapshots;
  }
  get(environmentId: string, threadId: string) {
    const key = JSON.stringify([environmentId, threadId]);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { session: this.create(environmentId, threadId), readers: 0, unsubscribe: () => {}, loading: Boolean(this.snapshots) };
      const current = entry;
      let saved: unknown;
      current.unsubscribe = current.session.subscribe(() => {
        const state = current.session.getState();
        if (state.status === "closed") void this.snapshots?.remove?.(key).catch(() => {});
        if (state.status === "live" && state.projection && saved !== state.projection &&
          !state.projection.runs.some(run => !["completed", "failed", "interrupted", "cancelled"].includes(run.status))) {
          saved = state.projection;
          void this.snapshots?.save(key, { projection: state.projection, sequence: state.sequence, history: state.history }).catch(() => {});
        }
        // Hover warms one bounded snapshot, then stops the subscription until a viewer mounts.
        if (!current.readers && current.session.getState().status === "live") current.session.thread.stop();
      });
      this.entries.set(key, entry);
      if (this.snapshots) void this.snapshots.load(key).then(snapshot => {
        if (this.entries.get(key) !== current || !snapshot || current.session.getState().projection ||
          snapshot.projection?.thread.id !== threadId || !Number.isSafeInteger(snapshot.sequence) || snapshot.sequence < 0) return;
        current.session.thread.receive({ kind: "snapshot", projection: snapshot.projection,
          snapshotSequence: snapshot.sequence, historyCursor: snapshot.history.cursor,
          hasMoreHistory: snapshot.history.hasMore, latestLocalTurnOrdinal: snapshot.history.latestLocalTurnOrdinal } as never);
      }).catch(() => {}).finally(() => {
        current.loading = false;
        if (this.entries.get(key) === current) current.session.thread.start();
      });
    } else {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    if (!entry.loading) entry.session.thread.start();
    this.trim(key);
    return entry.session;
  }
  warm(environmentId: string, threadId: string) {
    const entry = this.entries.get(JSON.stringify([environmentId, threadId]));
    if (!entry?.session.getState().projection) this.get(environmentId, threadId);
  }
  retain(environmentId: string, threadId: string) {
    const key = JSON.stringify([environmentId, threadId]);
    const entry = this.entries.get(key);
    if (!entry) return () => {};
    entry.readers++;
    if (!entry.loading) entry.session.thread.start();
    return () => {
      entry.readers--;
      if (!entry.readers) entry.session.thread.stop();
      this.trim();
    };
  }
  private trim(protectedKey?: string) {
    while (this.entries.size > this.limit) {
      const candidate = [...this.entries].find(([key, value]) => key !== protectedKey && !value.readers);
      if (!candidate) break;
      this.entries.delete(candidate[0]);
      candidate[1].unsubscribe();
      candidate[1].session.close();
    }
  }
  close() {
    for (const entry of this.entries.values()) { entry.unsubscribe(); entry.session.close(); }
    this.entries.clear();
  }
}

export const nativeThreadSessions = new NativeThreadSessions((environmentId, threadId) =>
  new ChatSession(environmentId, threadId, new ChatRpc({ origin: location.origin }), localStorage), 6, nativeThreadSnapshotStore());
