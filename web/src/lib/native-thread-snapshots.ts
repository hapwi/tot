import type { ChatThreadState } from "./chat/thread.ts";

export type NativeThreadSnapshot = Pick<ChatThreadState, "projection" | "sequence" | "history">;
export type NativeThreadSnapshotStore = {
  load(key: string): Promise<NativeThreadSnapshot | undefined>;
  save(key: string, value: NativeThreadSnapshot): Promise<void>;
  remove?(key: string): Promise<void>;
};

/** Bounded display cache, following T3's persisted projection/cursor approach (MIT).
 * Cached messages are never command receipts or evidence of a live execution state.
 */
export function nativeThreadSnapshotStore(): NativeThreadSnapshotStore {
  let database: Promise<IDBDatabase> | undefined;
  const open = () =>
    (database ??= new Promise((resolve, reject) => {
      const request = indexedDB.open("tot-worker-conversations-v1", 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("threads", { keyPath: "key" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        database = undefined;
        reject(request.error);
      };
      request.onblocked = () => {
        database = undefined;
        reject(new Error("The conversation cache is busy."));
      };
    }));
  return {
    async load(key) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const request = db.transaction("threads").objectStore("threads").get(key);
        request.onsuccess = () => resolve(request.result?.value);
        request.onerror = () => reject(request.error);
      });
    },
    async save(key, value) {
      // Do not serialize expanded transcripts or large tool outputs on every streaming token.
      if (JSON.stringify(value).length > 512_000) return;
      const db = await open();
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction("threads", "readwrite"),
          store = transaction.objectStore("threads");
        store.put({ key, value, savedAt: Date.now() });
        const request = store.getAll();
        request.onsuccess = () => {
          const rows = request.result.sort((a, b) => b.savedAt - a.savedAt);
          for (const row of rows.slice(6)) store.delete(row.key);
        };
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    },
    async remove(key) {
      const db = await open();
      await new Promise<void>((resolve, reject) => {
        const request = db.transaction("threads", "readwrite").objectStore("threads").delete(key);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
    },
  };
}
