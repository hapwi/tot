import { getJson } from "./api";
import { currentMachine, machineEpoch } from "./machines";

export type ProjectChanges = {
  items: {
    projectId: string;
    title: string;
    additions: number;
    deletions: number;
    truncated: boolean;
  }[];
  unavailable: { projectId?: string; title: string; error: string }[];
  nonGit?: { projectId: string; title: string }[];
  truncated: boolean;
};
export type ProjectChangesState = {
  scope: string;
  data?: ProjectChanges;
  error?: string;
  fetching: boolean;
  checkedAt?: number;
};

/** Cached results older than this are quietly refreshed when the menu opens. */
export const PROJECT_CHANGES_STALE_MS = 30_000;

const idle = (scope: string): ProjectChangesState => ({
  scope,
  fetching: false,
});
let state: ProjectChangesState = idle("");
let inflight: { scope: string; promise: Promise<void> } | null = null;
const listeners = new Set<() => void>();
const set = (next: ProjectChangesState) => {
  state = next;
  for (const listener of listeners) listener();
};

export const subscribeProjectChanges = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const projectChangesState = () => state;
export const emptyProjectChangesState = idle;

/** Identifies the machine and T3 environment a result belongs to; a different scope never reuses data. */
export const projectChangesScope = (environmentId: string) => {
  const machine = currentMachine();
  return `${machine ? `${machine.instanceId}@${machine.endpoint}` : "local"}#${machineEpoch()}#${environmentId}`;
};

/** Reads the inventory for `scope`. One request is shared by all callers; failures keep the last good data. */
export function refreshProjectChanges(
  scope: string,
  { staleAfter = 0 }: { staleAfter?: number } = {},
) {
  if (inflight?.scope === scope) return inflight.promise;
  const known = state.scope === scope ? state : idle(scope);
  if (known.data && known.checkedAt && Date.now() - known.checkedAt < staleAfter)
    return Promise.resolve();
  set({ ...known, fetching: true });
  const promise = getJson<ProjectChanges>("/api/workbench/changed-projects")
    .then((data) => {
      if (state.scope === scope) set({ scope, data, fetching: false, checkedAt: Date.now() });
    })
    .catch((error: unknown) => {
      if (state.scope === scope)
        set({
          ...state,
          fetching: false,
          error: error instanceof Error ? error.message : "The request failed.",
        });
    })
    .finally(() => {
      if (inflight?.promise === promise) inflight = null;
    });
  inflight = { scope, promise };
  return promise;
}
