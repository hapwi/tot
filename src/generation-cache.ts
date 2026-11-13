/**
 * Keeps one derived value per store generation. A live store's generation is its task read
 * revision; a lifecycle snapshot is itself one generation. Other read adapters are not cached.
 */
export function generationCache<T>() {
  const cache = new WeakMap<object, { revision: number | undefined; value: T }>();
  return (store: object, build: () => T): T => {
    const revision = (store as { taskReadRevision?: number }).taskReadRevision;
    if (revision === undefined && !("lifecycleRows" in store)) return build();
    const hit = cache.get(store);
    if (hit && hit.revision === revision) return hit.value;
    const value = build();
    cache.set(store, { revision, value });
    return value;
  };
}
