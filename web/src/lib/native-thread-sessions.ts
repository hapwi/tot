import { ChatSession } from "./chat/session.ts";
import { ChatRpc } from "./chat/rpc.ts";

/** Keep recent native conversations warm, as T3's shared thread store does (MIT).
 * Each viewer owns its transport: reconnecting it must never reset Tot's main chat socket.
 */
export class NativeThreadSessions {
  private entries = new Map<string, { session: ChatSession; readers: number; unsubscribe: () => void }>();
  private create: (environmentId: string, threadId: string) => ChatSession;
  private limit: number;
  constructor(create: (environmentId: string, threadId: string) => ChatSession, limit = 6) {
    this.create = create;
    this.limit = limit;
  }
  get(environmentId: string, threadId: string) {
    const key = JSON.stringify([environmentId, threadId]);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { session: this.create(environmentId, threadId), readers: 0, unsubscribe: () => {} };
      const current = entry;
      current.unsubscribe = current.session.subscribe(() => {
        // Hover warms one bounded snapshot, then stops the subscription until a viewer mounts.
        if (!current.readers && current.session.getState().status === "live") current.session.thread.stop();
      });
      this.entries.set(key, entry);
    } else {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    entry.session.thread.start();
    this.trim(key);
    return entry.session;
  }
  retain(environmentId: string, threadId: string) {
    const key = JSON.stringify([environmentId, threadId]);
    const entry = this.entries.get(key);
    if (!entry) return () => {};
    entry.readers++;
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
  new ChatSession(environmentId, threadId, new ChatRpc({ origin: location.origin }), localStorage));
