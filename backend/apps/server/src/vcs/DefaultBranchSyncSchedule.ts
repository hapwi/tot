/**
 * Decides which project roots the periodic default-branch sync reads on a tick.
 *
 * T3 polls remotes only for roots someone views (VcsStatusBroadcaster) and for auto-pull projects.
 * Tot also keeps unviewed projects' tracking refs current for closeout and cleanup, so those roots
 * stay covered on a slower cadence. Merge events refresh their project immediately and bypass this.
 */
export const UNVIEWED_SYNC_MS = 10 * 60_000;
export const UNAVAILABLE_SYNC_MS = 60 * 60_000;
export const MAX_FAILURE_BACKOFF_MS = 60 * 60_000;

export type DefaultBranchSyncOutcome = "current" | "ahead" | "behind" | "diverged" | "unavailable";

interface RootState {
  readonly attemptedAt: number;
  readonly outcome: DefaultBranchSyncOutcome | "failed";
  readonly failures: number;
}

export function makeDefaultBranchSyncSchedule() {
  const roots = new Map<string, RootState>();
  const waitFor = (state: RootState) =>
    state.outcome === "failed"
      ? Math.min(UNVIEWED_SYNC_MS * 2 ** (state.failures - 1), MAX_FAILURE_BACKOFF_MS)
      : state.outcome === "unavailable"
        ? UNAVAILABLE_SYNC_MS
        : UNVIEWED_SYNC_MS;
  return {
    /** Auto-pull roots keep the configured fetch cadence unless they failed or have no remote. */
    due(cwd: string, nowMs: number, autoPull: boolean): boolean {
      const state = roots.get(cwd);
      if (state === undefined) return true;
      if (autoPull && state.outcome !== "failed" && state.outcome !== "unavailable") return true;
      return nowMs - state.attemptedAt >= waitFor(state);
    },
    record(cwd: string, nowMs: number, outcome: DefaultBranchSyncOutcome | "failed") {
      const failures = outcome === "failed" ? (roots.get(cwd)?.failures ?? 0) + 1 : 0;
      roots.set(cwd, { attemptedAt: nowMs, outcome, failures });
    },
    forget(cwd: string) {
      roots.delete(cwd);
    },
  };
}
