type Snapshot<T> = { items: T[] | undefined; error: string; stale?: true };
type Timer = ReturnType<typeof setTimeout>;

type InventorySource<T> = {
  epoch: () => number;
  list: (projectId: string, signal: AbortSignal) => Promise<T[]>;
  visible: () => boolean;
  watch: (wake: () => void) => () => void;
};

type Entry<T> = {
  epoch: number;
  projectId: string;
  snapshot: Snapshot<T>;
  staleSnapshot?: Snapshot<T>;
  listeners: Map<() => void, number>;
  settledAt?: number;
  poll?: Timer;
  flight?: { controller: AbortController; timeout: Timer };
  unwatch?: () => void;
  mutation: number;
};

const timeoutMs = 20_000;
const maxIdleProjects = 32;

export function createWorkspaceInventory<T>(source: InventorySource<T>) {
  const cold: Snapshot<T> = { items: undefined, error: "" };
  const projects = new Map<string, Entry<T>>();

  function publish(entry: Entry<T>, snapshot: Snapshot<T>) {
    entry.snapshot = snapshot;
    entry.staleSnapshot = snapshot.items && !snapshot.error ? { ...snapshot, stale: true } : undefined;
    entry.settledAt = Date.now();
    for (const notify of entry.listeners.keys()) notify();
  }

  function cancelFlight(entry: Entry<T>) {
    const flight = entry.flight;
    if (!flight) return;
    entry.flight = undefined;
    clearTimeout(flight.timeout);
    flight.controller.abort();
  }

  function dispose(entry: Entry<T>) {
    clearTimeout(entry.poll);
    cancelFlight(entry);
    entry.unwatch?.();
    entry.listeners.clear();
  }

  function current(entry: Entry<T>) {
    return source.epoch() === entry.epoch && projects.get(entry.projectId) === entry;
  }

  function schedule(entry: Entry<T>, retry = false) {
    clearTimeout(entry.poll);
    if (!entry.listeners.size || !current(entry)) return;
    // A loopback host can still answer when the browser reports it is offline.
    if (!source.visible() || entry.flight) return;
    const interval = Math.min(...entry.listeners.values());
    const delay = entry.settledAt === undefined || (retry && entry.snapshot.error)
      ? 0
      : entry.settledAt + interval - Date.now();
    if (delay > 0) entry.poll = setTimeout(() => schedule(entry), delay);
    else refresh(entry);
  }

  function refresh(entry: Entry<T>) {
    const controller = new AbortController();
    function finish(snapshot: Snapshot<T>) {
      if (!current(entry) || entry.flight?.controller !== controller) return;
      clearTimeout(entry.flight.timeout);
      entry.flight = undefined;
      publish(entry, snapshot);
      schedule(entry);
    }
    const timeout = setTimeout(() => {
      controller.abort();
      finish({ ...entry.snapshot, error: "Workspace preview timed out." });
    }, timeoutMs);
    entry.flight = { controller, timeout };
    void source.list(entry.projectId, controller.signal).then(
      (items) => finish({ items, error: "" }),
      (e: unknown) => finish({
        ...entry.snapshot,
        error: e instanceof Error && e.message ? e.message : "Workspace state is unavailable.",
      }),
    );
  }

  function trimIdle() {
    const idle = [...projects.values()].filter((entry) => !entry.listeners.size);
    for (const entry of idle.slice(0, Math.max(0, idle.length - maxIdleProjects))) {
      projects.delete(entry.projectId);
      dispose(entry);
    }
  }

  return {
    reset() {
      for (const entry of projects.values()) dispose(entry);
      projects.clear();
    },
    scope(epoch: number, projectId?: string, interval = 5000) {
      const lookup = () =>
        projectId && epoch === source.epoch() ? projects.get(projectId) : undefined;
      return {
        getSnapshot() {
          const entry = lookup();
          if (!entry) return cold;
          // A normal background refresh must not flash a reconnect banner on every poll.
          if (!entry.listeners.size && entry.staleSnapshot && entry.settledAt !== undefined &&
              Date.now() >= entry.settledAt + interval)
            return entry.staleSnapshot;
          return entry.snapshot;
        },
        subscribe(notify: () => void) {
          if (!projectId || epoch !== source.epoch()) return () => {};
          const entry: Entry<T> = lookup() ?? {
            epoch, projectId, snapshot: cold, listeners: new Map(), mutation: 0,
          };
          const first = !entry.listeners.size;
          // Map order records the most recent visit for idle entry eviction.
          projects.delete(projectId);
          projects.set(projectId, entry);
          entry.listeners.set(notify, interval);
          if (first) entry.unwatch = source.watch(() => schedule(entry, true));
          schedule(entry, first);
          return () => {
            entry.listeners.delete(notify);
            if (entry.listeners.size) {
              schedule(entry);
              return;
            }
            entry.unwatch?.();
            entry.unwatch = undefined;
            clearTimeout(entry.poll);
            // A bounded read can finish across a popover-to-tab transition.
            trimIdle();
          };
        },
        async mutate(write: () => Promise<T[]>) {
          const entry = lookup();
          if (!entry) throw new Error("The workspace or machine has changed.");
          const version = ++entry.mutation;
          const items = await write();
          if (current(entry) && entry.mutation === version) {
            cancelFlight(entry);
            publish(entry, { items, error: "" });
            schedule(entry);
          }
        },
      };
    },
  };
}

type PreviewChoice = {
  isDefault: boolean;
  running: boolean;
  workspace: {
    services: readonly { state: string }[];
    preview?: { pending?: unknown } | null;
    waiting?: object | null;
    reviewed?: boolean;
  };
};

export function currentWorkspaces<T extends PreviewChoice>(states: readonly T[]) {
  return states.filter(({ isDefault, running, workspace }) => isDefault || running ||
    workspace.services.some((service) => service.state === "starting") ||
    !!workspace.preview?.pending || (!workspace.reviewed && Object.keys(workspace.waiting ?? {}).length > 0));
}
