// Protocol fixture for host tests. Not packaged as a client.
export type PromptStashSyncEntry = { id: string; createdAt: string; pendingImageCount?: number };
type SyncState = {
  migrated: boolean;
  revision: number | null;
  put: string[];
  remove: string[];
  rejected: string[];
};
type Remote = { revision: number; entries?: unknown[] };

const SYNC_INTERVAL_MS = 15_000;
const newestFirst = (a: PromptStashSyncEntry, b: PromptStashSyncEntry) =>
  b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);

/**
 * Keeps the stash that localStorage holds per origin in step with the Tot
 * instance, so the desktop, browser and phone clients share one list. Local
 * writes stay immediate and work offline; they are queued as ids and pushed
 * when the instance is reachable. The first run queues every existing local
 * entry, so a per-client stash is merged by id rather than replaced. An entry
 * the instance rejects as invalid or oversize is dropped from the queue so it
 * cannot block others, but stays in the local stash and is retried only when
 * it is saved again.
 */
export function createPromptStashSync<E extends PromptStashSyncEntry>(options: {
  endpoint: string;
  maxEntries: number;
  storageKey: string;
  storage: Pick<Storage, "getItem" | "setItem">;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  getEntries: () => ReadonlyArray<E>;
  replaceEntries: (entries: E[]) => void;
  decodeEntries: (entries: unknown[]) => E[];
}) {
  const load = (): SyncState => {
    try {
      const value = JSON.parse(options.storage.getItem(options.storageKey) ?? "null");
      if (value && Array.isArray(value.put) && Array.isArray(value.remove))
        return {
          migrated: value.migrated === true,
          revision: typeof value.revision === "number" ? value.revision : null,
          put: value.put,
          remove: value.remove,
          rejected: Array.isArray(value.rejected) ? value.rejected : [],
        };
    } catch {}
    return { migrated: false, revision: null, put: [], remove: [], rejected: [] };
  };
  const save = (state: SyncState) => {
    try {
      options.storage.setItem(options.storageKey, JSON.stringify(state));
    } catch {}
  };
  const post = async (body: {
    put?: E[];
    remove?: string[];
  }): Promise<"accepted" | "rejected" | "failed"> => {
    const response = await options.request(options.endpoint, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-tot-request": "1" },
      body: JSON.stringify(body),
    });
    if (response.ok) return "accepted";
    // A request the instance rejects as invalid can never succeed.
    return response.status === 400 || response.status === 413 ? "rejected" : "failed";
  };
  const pull = async (revision: number | null) => {
    const response = await options.request(
      revision === null ? options.endpoint : `${options.endpoint}?revision=${revision}`,
      { credentials: "same-origin" },
    );
    if (!response.ok) throw new Error(`Stash sync returned ${response.status}.`);
    const value: Remote = await response.json();
    if (typeof value.revision !== "number" || (value.entries && !Array.isArray(value.entries)))
      throw new Error("Stash sync returned an unexpected response.");
    return value;
  };

  async function pass() {
    let state = load();
    if (!state.migrated) {
      state = { ...state, migrated: true, put: options.getEntries().map((entry) => entry.id) };
      save(state);
    }
    if (state.remove.length) {
      const sent = state.remove;
      if ((await post({ remove: sent })) === "failed")
        throw new Error("Stash removal was not accepted.");
      state = load();
      const sentIds = new Set(sent);
      state.remove = state.remove.filter((id) => !sentIds.has(id));
      save(state);
    }
    for (const id of state.put) {
      const entry = options.getEntries().find((candidate) => candidate.id === id);
      const settled = async (rejected = false) => {
        const current = load();
        current.put = current.put.filter((candidate) => candidate !== id);
        if (rejected && !current.rejected.includes(id)) current.rejected.push(id);
        save(current);
      };
      if (!entry) {
        // Each acknowledgement rereads and updates the same durable stash queue.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        await settled();
        continue;
      }
      if (entry.pendingImageCount) continue;
      const result = await post({ put: [entry] });
      if (result === "failed") throw new Error("Stash entry was not accepted.");
      // A newer version saved while this one was in flight stays queued.
      if (options.getEntries().find((candidate) => candidate.id === id) === entry)
        await settled(result === "rejected");
    }
    const remote = await pull(load().revision);
    state = load();
    state.revision = remote.revision;
    const local = options.getEntries();
    state.rejected = state.rejected.filter((id) => local.some((entry) => entry.id === id));
    save(state);
    if (!remote.entries) return;
    const unsent = new Set([...state.put, ...state.rejected]);
    const merged = new Map(options.decodeEntries(remote.entries).map((entry) => [entry.id, entry]));
    for (const entry of local) if (unsent.has(entry.id)) merged.set(entry.id, entry);
    for (const id of state.remove) merged.delete(id);
    const next = [...merged.values()].sort(newestFirst).slice(0, options.maxEntries);
    if (JSON.stringify(next) !== JSON.stringify(local)) options.replaceEntries(next);
  }

  let running: Promise<void> | null = null;
  let again = false;
  const sync = (): Promise<void> => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await pass();
        } while (again);
      } catch (error) {
        console.debug("[PROMPT-STASH] Sync is waiting for the Tot instance.", error);
      } finally {
        running = null;
      }
    })();
    return running;
  };
  const queue = (change: (state: SyncState) => void) => {
    const state = load();
    change(state);
    save(state);
    void sync();
  };

  return {
    sync,
    put: (id: string) =>
      queue((state) => {
        state.rejected = state.rejected.filter((candidate) => candidate !== id);
        if (!state.put.includes(id)) state.put.push(id);
      }),
    remove: (id: string) =>
      queue((state) => {
        state.put = state.put.filter((candidate) => candidate !== id);
        state.rejected = state.rejected.filter((candidate) => candidate !== id);
        if (!state.remove.includes(id)) state.remove.push(id);
      }),
    start() {
      void sync();
      if (typeof window === "undefined") return;
      const visible = () => {
        if (document.visibilityState === "visible") void sync();
      };
      const online = () => void sync();
      window.addEventListener("online", online);
      window.addEventListener("focus", visible);
      document.addEventListener("visibilitychange", visible);
      const timer = setInterval(visible, SYNC_INTERVAL_MS);
      return () => {
        window.removeEventListener("online", online);
        window.removeEventListener("focus", visible);
        document.removeEventListener("visibilitychange", visible);
        clearInterval(timer);
      };
    },
  };
}
