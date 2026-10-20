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
