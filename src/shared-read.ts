/** Share only overlapping reads. Never retain a completed value or a failed request. */
export function sharedRead<T>() {
  const pending = new Map<string, Promise<T>>();
  return (key: string, read: () => Promise<T>) => {
    const active = pending.get(key);
    if (active) return active;
    const result = read().finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  };
}
