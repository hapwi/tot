/** Index a snapshot without changing the first-match behavior of Array.find. */
export function firstBy<T, K>(values: Iterable<T>, key: (value: T) => K): Map<K, T> {
  const index = new Map<K, T>();
  for (const value of values) {
    const id = key(value);
    if (!index.has(id)) index.set(id, value);
  }
  return index;
}
