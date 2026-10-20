/** Keys for lists without ids: each item's own identity, numbered only when it repeats. */
export function keyedItems<T>(items: readonly T[], identity: (item: T) => string) {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = identity(item);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { key: count ? `${base}\u0000${count}` : base, item };
  });
}
