/** True when both arrays hold the same elements by identity, in order. Mirrors T3 `arrayElementsEqual`. */
export function arrayElementsEqual<T>(a: readonly T[], b: readonly T[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function shallowEqual<T extends object>(a: T, b: T) {
  if (a === b) return true;
  const keys = Object.keys(a) as (keyof T)[];
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) if (!Object.is(a[key], b[key])) return false;
  return true;
}

const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};
const hasId = (value: unknown): value is { id: string } =>
  isPlain(value) && typeof value.id === "string";

/**
 * Returns `prev` wherever `next` holds the same data, and `next` (with unchanged children replaced
 * by their previous objects) wherever it differs. Entities with a string `id` are matched by id,
 * other array elements by position. Reconciling every fetch through this keeps object identity
 * stable across refreshes, so memoized rows and selectors skip unchanged data.
 */
export function share<T>(prev: unknown, next: T): T {
  if (prev === next) return next;
  if (Array.isArray(next)) {
    if (!Array.isArray(prev)) return next;
    const byId =
      next.length > 0 && hasId(next[0]) && prev.length > 0 && hasId(prev[0])
        ? new Map(prev.map((item) => [(item as { id: string }).id, item]))
        : null;
    let same = prev.length === next.length;
    const merged = next.map((item, index) => {
      const old = byId ? (hasId(item) ? byId.get(item.id) : undefined) : prev[index];
      const result = share(old, item);
      if (result !== prev[index]) same = false;
      return result;
    });
    return (same ? prev : merged) as T;
  }
  if (isPlain(next)) {
    if (!isPlain(prev)) return next;
    const keys = Object.keys(next);
    let same = keys.length === Object.keys(prev).length;
    const merged: Record<string, unknown> = {};
    for (const key of keys) {
      const result = share(prev[key], next[key]);
      merged[key] = result;
      if (result !== prev[key]) same = false;
    }
    return (same ? prev : merged) as T;
  }
  return next;
}

/** Like `share` for arrays of keyless records: previous elements are reused by a caller-supplied key. */
export function shareKeyed<T>(
  prev: readonly T[] | null | undefined,
  next: T[],
  keyOf: (item: T) => string,
): T[] {
  if (!prev) return next;
  const old = new Map(prev.map((item) => [keyOf(item), item]));
  const merged = next.map((item) => share(old.get(keyOf(item)), item));
  return (arrayElementsEqual(prev, merged) ? prev : merged) as T[];
}
