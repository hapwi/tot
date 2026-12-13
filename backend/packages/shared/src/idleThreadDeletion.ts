type DeletionState = {
  runs: readonly { id: string; status: string; queueHeld?: boolean | null | undefined }[];
  runtimeRequests: readonly { status: string }[];
  subagents: readonly { status: string }[];
};

const terminal = new Set(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);

export function idleThreadDeletionBlock(projection: DeletionState): string | undefined {
  if (projection.runs.some((run) => run.status === "queued" && run.queueHeld))
    return "This worker has held messages. Review them in the queued-message controls before deleting.";
  if (projection.runs.some((run) => run.status === "queued"))
    return "This worker has queued messages. Let them finish or review them before deleting.";
  if (projection.runs.some((run) => !terminal.has(run.status)))
    return "This worker is still active. Let it finish or stop it separately before deleting.";
  if (projection.runtimeRequests.some((request) => request.status === "pending"))
    return "This worker has a pending decision. Resolve it before deleting.";
  if (projection.subagents.some((child) => !terminal.has(child.status)))
    return "This worker still has unfinished child work. Review it before deleting.";
}

/** A close-out must not cancel work that started after the caller inspected the thread. */
export function idleThreadDeletionRejection(expectedRunIds: readonly string[], projection: DeletionState) {
  const expected = new Set(expectedRunIds);
  return idleThreadDeletionBlock(projection) ??
    (expectedRunIds.length !== projection.runs.length || projection.runs.some((run) => !expected.has(run.id))
      ? "The worker changed since it was inspected. Review its current work before deleting."
      : undefined);
}
