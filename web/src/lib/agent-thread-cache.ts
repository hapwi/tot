import type { AgentThreadResponse } from "./api";

export type ThreadSnapshot = AgentThreadResponse & {
  afterPosition: number | null;
  historyBefore?: number | null;
};
const cache = new Map<string, { value: ThreadSnapshot; bytes: number }>();
const MAX_THREADS = 6;
const MAX_BYTES = 6_000_000;
const ENTRY_BYTES = 1_500_000;

export const threadCacheKey = (environment: string, threadId: string) =>
  JSON.stringify([environment, threadId]);
export function cachedThread(key: string) {
  const entry = cache.get(key);
  if (entry) {
    cache.delete(key);
    cache.set(key, entry);
  }
  return entry?.value;
}
export function cacheThread(key: string, snapshot: ThreadSnapshot) {
  let value = snapshot;
  let bytes = JSON.stringify(value).length * 2;
  // Keep recent content readable immediately; older history remains available on demand.
  // Never reset the tail poll cursor and silently download the entire thread again.
  while (bytes > ENTRY_BYTES && value.items.length > 1) {
    const items = value.items.slice(Math.ceil(value.items.length / 4));
    value = { ...value, items, historyBefore: items[0]?.position ?? value.historyBefore };
    bytes = JSON.stringify(value).length * 2;
  }
  cache.delete(key);
  if (bytes <= ENTRY_BYTES) cache.set(key, { value, bytes });
  while (
    cache.size > MAX_THREADS ||
    [...cache.values()].reduce((n, entry) => n + entry.bytes, 0) > MAX_BYTES
  )
    cache.delete(cache.keys().next().value!);
}

export function agentThreadUrl(
  threadId: string,
  params: Record<string, string | number> = {},
  environmentId?: string | null,
) {
  return `/api/agent?${new URLSearchParams({ threadId, ...(environmentId ? { environmentId } : {}), ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) })}`;
}

const warming = new Set<string>();
/** Read the recent window a viewer would open with, ahead of a likely open. A cached thread is left
 * to its viewer's continuation read, so warming never rewinds what a reader already has. */
export function warmThread(key: string, read: () => Promise<AgentThreadResponse>) {
  if (cache.has(key) || warming.has(key)) return;
  warming.add(key);
  void read()
    .then((res) => {
      if (cache.has(key)) return;
      const items = [...res.items].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      cacheThread(key, {
        ...res,
        items,
        afterPosition: items.length ? Math.max(0, (items.at(-1)?.position ?? 1) - 1) : null,
        historyBefore: res.historyBefore ?? null,
      });
    })
    .catch(() => {})
    .finally(() => warming.delete(key));
}
