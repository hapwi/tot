/** Shared list with a trailing read: a save arriving during a fetch must not be lost. */
export function createPersonaCatalog<T>(read: () => Promise<T[]>) {
  let items: T[] = [];
  let generation = 0;
  let status = { items, loaded: false, loading: false, error: null as string | null };
  let stable = { items, loaded: false, error: null as string | null };
  let flight: { again: boolean; promise: Promise<void> } | null = null;
  const listeners = new Set<() => void>();
  const syncStable = () => {
    if (
      stable.items !== status.items ||
      stable.loaded !== status.loaded ||
      stable.error !== status.error
    ) {
      stable = { items: status.items, loaded: status.loaded, error: status.error };
    }
  };
  const emit = () => {
    syncStable();
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => items,
    getStatus: () => status,
    getCatalog: () => stable,
    get subscriberCount() {
      return listeners.size;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reset() {
      generation++;
      flight = null;
      items = [];
      status = { items, loaded: false, loading: false, error: null };
      emit();
    },
    update(transform: (current: T[]) => T[]) {
      items = transform(items);
      status = { ...status, items };
      emit();
    },
    refresh(): Promise<void> {
      if (flight) {
        flight.again = true;
        return flight.promise;
      }
      const started = generation;
      const request = { again: false, promise: Promise.resolve() };
      flight = request;
      status = { ...status, loading: true, error: null };
      request.promise = (async () => {
        do {
          request.again = false;
          try {
            const result = await read();
            if (generation !== started) return;
            // This is JSON from the host. Preserve row identities during status
            // polls so an unchanged catalog does not rerender every chat consumer.
            const rows = result.map((row, i) =>
              i < items.length && JSON.stringify(row) === JSON.stringify(items[i]) ? items[i]! : row);
            if (rows.length !== items.length || rows.some((row, i) => row !== items[i])) items = rows;
            status = { items, loaded: true, loading: true, error: null };
          } catch (error) {
            if (generation !== started) return;
            status = {
              ...status,
              error: error instanceof Error ? error.message : "Personas could not be loaded.",
            };
          }
          if (request.again) emit();
        } while (generation === started && request.again);
        // Clear the flight in the same continuation as the last read. A save
        // in the following microtask must start a new request.
        if (flight === request) {
          flight = null;
          status = { ...status, loading: false };
          emit();
        }
      })();
      emit();
      return request.promise;
    },
  };
}
