import { useSyncExternalStore } from "react";
import { ApiError, getJson, post } from "@/lib/api";
import { machineEpoch, machineStorageKey, subscribeMachines } from "@/lib/machines";
import {
  rememberDismissed,
  updateActive,
  updateCandidate,
  updateOutcome,
  type ProviderMaintenanceView,
  type ProviderRow,
  type UpdateOutcome,
} from "../../../src/shared/provider-maintenance.ts";

/** What the selected Tot host reported, or why it cannot manage providers. */
export type ProviderSnapshot =
  | { phase: "loading" }
  | { phase: "unsupported" }
  | { phase: "unavailable"; reason: string }
  | { phase: "error"; message: string }
  | { phase: "ready"; view: ReadyView };
export type ReadyView = Extract<ProviderMaintenanceView, { available: true }>;

export type Requested = { instanceId: string; version: string; since: number; queued?: boolean };
type State = {
  epoch: number;
  snapshot: ProviderSnapshot;
  requested: Requested[];
  /** Results of updates started from this window, kept for the notice until it is dismissed. */
  outcomes: Record<string, { outcome: UpdateOutcome; version: string }>;
  checking: boolean;
};

const DISMISSED_KEY = "tot:provider-update-dismissed:v1";
const POLL_MS = 1500;
const WAIT_FOR_START_MS = 30_000;
const listeners = new Set<() => void>();
let state: State = fresh();
let polling: ReturnType<typeof setTimeout> | null = null;
let loading: Promise<void> | null = null;

function fresh(): State {
  return {
    epoch: machineEpoch(),
    snapshot: { phase: "loading" },
    requested: [],
    outcomes: {},
    checking: false,
  };
}
function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}
function view(): ReadyView | null {
  return state.snapshot.phase === "ready" ? state.snapshot.view : null;
}

/** A different Tot host is a different set of providers: forget everything about the last one. */
subscribeMachines(() => {
  if (polling) clearTimeout(polling);
  polling = null;
  loading = null;
  state = fresh();
  for (const listener of listeners) listener();
});

function accept(next: ProviderMaintenanceView, epoch: number) {
  if (epoch !== machineEpoch()) return;
  if (!next.available) {
    set({ snapshot: { phase: "unavailable", reason: next.reason }, requested: [] });
    return;
  }
  const outcomes = { ...state.outcomes };
  const requested = state.requested.filter((request) => {
    if (request.queued) return true;
    const row = next.providers.find((p) => p.instanceId === request.instanceId);
    const outcome = updateOutcome(row, request.since);
    if (outcome === "waiting") return Date.now() - request.since < WAIT_FOR_START_MS;
    if (outcome !== "running") outcomes[request.instanceId] = { outcome, version: request.version };
    return outcome === "running";
  });
  set({ snapshot: { phase: "ready", view: next }, requested, outcomes });
  schedulePoll();
}

function active() {
  return (
    state.requested.length > 0 ||
    Boolean(view()?.refreshing || view()?.providers.some(updateActive))
  );
}
function schedulePoll() {
  if (polling || !active()) return;
  polling = setTimeout(() => {
    polling = null;
    void refreshProviders().catch(() => {});
    schedulePoll();
  }, POLL_MS);
}

export function refreshProviders() {
  if (loading) return loading;
  const epoch = machineEpoch();
  loading = getJson<ProviderMaintenanceView>("/api/providers", {
    signal: AbortSignal.timeout(15_000),
  })
    .then(
      (next) => accept(next, epoch),
      (error) => {
        if (epoch !== machineEpoch()) return;
        // Hosts older than provider management have no such route.
        set({
          snapshot:
            error instanceof ApiError && error.status === 404
              ? { phase: "unsupported" }
              : {
                  phase: "error",
                  message:
                    error instanceof Error ? error.message : "The providers could not be read.",
                },
        });
      },
    )
    .finally(() => {
      if (epoch === machineEpoch()) loading = null;
    });
  return loading;
}

/** Asks the host to look for newer versions. The host decides whether enough time has passed. */
export async function checkProviders(automatic: boolean) {
  const epoch = machineEpoch();
  set({ checking: true });
  try {
    accept(await post<ProviderMaintenanceView>("/api/providers/check", { automatic }), epoch);
  } finally {
    if (epoch === machineEpoch()) set({ checking: false });
  }
}

/** Rows an Update click would start now: the same eligibility as one Update, minus updates already requested. */
export function updatable(rows: readonly ProviderRow[], requested: readonly Requested[]) {
  return rows.filter(
    (row) =>
      !row.targetVersion &&
      updateCandidate(row) &&
      !requested.some((r) => r.instanceId === row.instanceId),
  );
}

/** "Update all" only when it covers every row with a newer version; otherwise say how many it covers. */
export function updateAllLabel(eligible: number, outdatedRows: number) {
  return eligible === outdatedRows ? "Update all" : `Update ${eligible}`;
}

function markRequested(row: ProviderRow, queued = false) {
  const { [row.instanceId]: _previous, ...outcomes } = state.outcomes;
  set({
    requested: [
      ...state.requested,
      {
        instanceId: row.instanceId,
        version: (row.targetVersion ?? row.latestVersion)!,
        since: Date.now(),
        queued,
      },
    ],
    outcomes,
  });
}

async function send(row: ProviderRow, epoch: number) {
  const version = (row.targetVersion ?? row.latestVersion)!;
  // The wait for the host to report this run starts when it is asked, not when the batch began.
  set({
    requested: [
      ...state.requested.filter((item) => item.instanceId !== row.instanceId),
      { instanceId: row.instanceId, version, since: Date.now() },
    ],
  });
  try {
    accept(
      await post<ProviderMaintenanceView>("/api/providers/update", {
        instanceId: row.instanceId,
        version,
      }),
      epoch,
    );
  } catch (error) {
    if (epoch !== machineEpoch()) return;
    set({ requested: state.requested.filter((item) => item.instanceId !== row.instanceId) });
    if (loading) await loading;
    await refreshProviders();
    throw error;
  }
}

/** The one place an update starts, and only from an explicit click on a specific version. */
export async function startUpdate(row: ProviderRow) {
  if (
    !(row.targetVersion ?? row.latestVersion) ||
    state.requested.some((r) => r.instanceId === row.instanceId)
  )
    return;
  const epoch = machineEpoch();
  markRequested(row);
  await send(row, epoch);
}

/**
 * Starts the eligible updates one at a time on the selected host, from one explicit click. Every row is
 * marked requested first, so a second click cannot repeat it. A host change drops the queued rows
 * instead of sending them to the new host. Returns the message of each row whose update could not start.
 */
export async function startUpdates(rows: readonly ProviderRow[]) {
  const epoch = machineEpoch();
  const batch = updatable(rows, state.requested);
  const failures: Record<string, string> = {};
  for (const row of batch) markRequested(row, true);
  for (const row of batch) {
    if (epoch !== machineEpoch()) break;
    try {
      // Provider refreshes share profile state and retain a per-provider failure in request order.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      await send(row, epoch);
    } catch (error) {
      failures[row.instanceId] =
        error instanceof Error ? error.message : "The update could not start.";
    }
  }
  return failures;
}

export function clearOutcome(instanceId: string) {
  const { [instanceId]: _gone, ...outcomes } = state.outcomes;
  set({ outcomes });
}

/** Settings and add/remove answer with the refreshed host view. */
export async function changeProviders(path: string, body: object) {
  const epoch = machineEpoch();
  accept(await post<ProviderMaintenanceView>(`/api/providers/${path}`, body), epoch);
}

export function useProviders() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
  );
  return current;
}

export function dismissedKeys(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(machineStorageKey(DISMISSED_KEY)) ?? "[]");
    return Array.isArray(stored) ? stored.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}
export function dismissKeys(keys: string[]) {
  try {
    localStorage.setItem(
      machineStorageKey(DISMISSED_KEY),
      JSON.stringify(rememberDismissed(dismissedKeys(), keys)),
    );
  } catch {
    // Private browsing: the notice may return next time.
  }
}
