/** Shared list with a trailing read: a save arriving during a fetch must not be lost. */
export function createPersonaCatalog<T>(read: () => Promise<T[]>) {
  let items: T[] = [];
  let generation = 0;
  let status = { items, loaded: false, loading: false, error: null as string | null };
  let flight: { again: boolean; promise: Promise<void> } | null = null;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => items,
    getStatus: () => status,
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
            items = result;
            status = { items, loaded: true, loading: true, error: null };
            emit();
          } catch (error) {
            if (generation !== started) return;
            status = {
              ...status,
              error: error instanceof Error ? error.message : "Personas could not be loaded.",
            };
            emit();
          }
        } while (generation === started && request.again);
      })().finally(() => {
        if (flight === request) {
          flight = null;
          status = { ...status, loading: false };
          emit();
        }
      });
      emit();
      return request.promise;
    },
  };
}
