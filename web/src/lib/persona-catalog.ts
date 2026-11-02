/** Shared list with a trailing read: a save arriving during a fetch must not be lost. */
export function createPersonaCatalog<T>(read: () => Promise<T[]>) {
  let items: T[] = [];
  let generation = 0;
  let flight: { again: boolean; promise: Promise<void> } | null = null;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => items,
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
      request.promise = (async () => {
        do {
          request.again = false;
          try {
            const result = await read();
            if (generation !== started) return;
            items = result;
            emit();
          } catch {
            // Keep the last good list; opening the picker or a later event retries.
          }
        } while (generation === started && request.again);
      })().finally(() => {
        if (flight === request) flight = null;
      });
      return request.promise;
    },
  };
}
