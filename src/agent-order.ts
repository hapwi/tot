type Job = {
  startedAt?: string | null;
  requestedAt?: string | null;
  threadId: string;
  runId?: string | null;
};
export function orderAgents<T extends Job>(jobs: T[]): T[] {
  return [...jobs].sort(
    (a, b) =>
      (a.startedAt ?? a.requestedAt ?? "\uffff").localeCompare(
        b.startedAt ?? b.requestedAt ?? "\uffff",
      ) ||
      a.threadId.localeCompare(b.threadId) ||
      (a.runId ?? "").localeCompare(b.runId ?? ""),
  );
}
