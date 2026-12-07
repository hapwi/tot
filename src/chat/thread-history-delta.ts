import { isRecord } from "../shared/json.ts";

type Row = { itemId: string; position: number };
type Page = Record<string, unknown> & { items: Row[] };
type Base = { sequence: number; page: Page };
type Patch = { base: number; drop: number; keep: number; items: Row[]; meta?: Record<string, unknown> };

export const maxThreadHistoryFrameBytes = 128 * 1024;
const preferredCompactBytes = 48 * 1024;
// Leave room for the frame envelope and a pagination cursor inserted by trimming.
const compactEnvelopeBytes = 128;

export function scopedHistoryPage(value: unknown): Page | null {
  if (!isRecord(value) || !Array.isArray(value.items)) return null;
  let previous = -1;
  const identities = new Set<string>();
  for (const item of value.items) {
    if (!isRecord(item) || typeof item.itemId !== "string" ||
      typeof item.position !== "number" || !Number.isSafeInteger(item.position) || item.position <= previous ||
      identities.has(item.itemId))
      return null;
    identities.add(item.itemId);
    previous = item.position;
  }
  return value as Page;
}

// Keep the full newest row. Previous rows remain available by position through the
// existing page endpoint, even though the stream only needs a rolling tail.
export function boundScopedHistoryPage(page: Page, preferredBytes: number, maxBytes: number): Page | null {
  const { items, ...meta } = page;
  const metadataBytes = Buffer.byteLength(JSON.stringify({ ...meta, items: [] }));
  if (metadataBytes > maxBytes) return null;
  if (!items.length) return page;
  let first = items.length - 1;
  let used = metadataBytes + Buffer.byteLength(JSON.stringify(items[first]));
  if (used > maxBytes) return null;
  while (first > 0) {
    const size = 1 + Buffer.byteLength(JSON.stringify(items[first - 1]));
    if (used + size > preferredBytes) break;
    used += size;
    first--;
  }
  if (!first) return page;
  return { ...meta, items: items.slice(first), hasMore: true, historyBefore: items[first]!.position };
}

export function boundedRecentHistory(value: unknown): Page | null {
  const page = scopedHistoryPage(value);
  return page && boundScopedHistoryPage(
    page, preferredCompactBytes - compactEnvelopeBytes, maxThreadHistoryFrameBytes - compactEnvelopeBytes,
  );
}

export function scopedHistoryFrame(previous: Base | undefined, sequence: number, page: Page) {
  let reset = false;
  let patch: Patch | undefined;
  if (previous) {
    const old = previous.page.items;
    const first = page.items[0]?.position ?? 0;
    const last = page.items.at(-1)?.position ?? -1;
    const drop = old.findIndex((row) => row.position >= first);
    const current = new Map(page.items.map((row) => [row.itemId, row.position]));
    let retained = -1;
    reset = (old.at(-1)?.position ?? -1) > last || (drop >= 0 &&
      old.slice(drop).some((row) => {
        const position = current.get(row.itemId);
        if (position === undefined || position <= retained) return true;
        retained = position;
        return false;
      }));
    if (!reset && drop >= 0) {
      let keep = 0;
      while (keep < page.items.length && drop + keep < old.length &&
        JSON.stringify(old[drop + keep]) === JSON.stringify(page.items[keep])) keep++;
      const { items: _old, ...oldMeta } = previous.page;
      const { items, ...meta } = page;
      patch = { base: previous.sequence, drop, keep, items: items.slice(keep),
        ...(JSON.stringify(meta) === JSON.stringify(oldMeta) ? {} : { meta }) };
    }
  }
  const snapshot = JSON.stringify({ v: 1, sequence, page, ...(reset ? { reset } : {}) });
  const delta = patch && JSON.stringify({ v: 1, sequence, ...patch });
  return delta && Buffer.byteLength(delta) + 64 < Buffer.byteLength(snapshot) ? delta : snapshot;
}
