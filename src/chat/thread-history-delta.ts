import { isRecord } from "../shared/json.ts";

type Row = { itemId: string; position: number };
type Page = Record<string, unknown> & { items: Row[] };
type Base = { sequence: number; page: Page };
type Patch = { base: number; drop: number; keep: number; items: Row[]; meta?: Record<string, unknown> };

export function scopedHistoryPage(value: unknown): Page | null {
  if (!isRecord(value) || !Array.isArray(value.items)) return null;
  let previous = -1;
  for (const item of value.items) {
    if (!isRecord(item) || typeof item.itemId !== "string" ||
      typeof item.position !== "number" || !Number.isSafeInteger(item.position) || item.position <= previous)
      return null;
    previous = item.position;
  }
  return value as Page;
}

export function scopedHistoryFrame(previous: Base | undefined, sequence: number, page: Page) {
  let reset = false;
  let patch: Patch | undefined;
  if (previous) {
    const old = previous.page.items;
    const first = page.items[0]?.position ?? 0;
    const last = page.items.at(-1)?.position ?? -1;
    const drop = old.findIndex((row) => row.position >= first);
    const current = new Map(page.items.map((row) => [row.position, row.itemId]));
    reset = (old.at(-1)?.position ?? -1) > last || (drop >= 0 &&
      old.slice(drop).some((row) => current.get(row.position) !== row.itemId));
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
