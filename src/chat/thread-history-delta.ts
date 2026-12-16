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

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!jsonEqual(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  let aCount = 0;
  for (const key in ao) {
    if (!Object.prototype.hasOwnProperty.call(ao, key) || ao[key] === undefined) continue;
    aCount++;
    if (!jsonEqual(ao[key], bo[key])) return false;
  }
  let bCount = 0;
  for (const key in bo) {
    if (!Object.prototype.hasOwnProperty.call(bo, key) || bo[key] === undefined) continue;
    bCount++;
  }
  return aCount === bCount;
}

export function scopedHistoryFrame(
  previous: Base | undefined,
  sequence: number,
  page: Page,
  pageJson?: string,
) {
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
        jsonEqual(old[drop + keep], page.items[keep])) keep++;
      const { items: _old, ...oldMeta } = previous.page;
      const { items, ...meta } = page;
      patch = { base: previous.sequence, drop, keep, items: items.slice(keep),
        ...(jsonEqual(meta, oldMeta) ? {} : { meta }) };
    }
  }
  const snapshot =
    pageJson !== undefined
      ? `{"v":1,"sequence":${sequence},"page":${pageJson}${reset ? ',"reset":true' : ""}}`
      : JSON.stringify({ v: 1, sequence, page, ...(reset ? { reset } : {}) });
  const delta = patch && JSON.stringify({ v: 1, sequence, ...patch });
  return delta && Buffer.byteLength(delta) + 64 < Buffer.byteLength(snapshot) ? delta : snapshot;
}
