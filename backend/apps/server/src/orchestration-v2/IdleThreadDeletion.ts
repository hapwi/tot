/** A close-out must not cancel work that started after the caller inspected the thread. */
export function idleThreadDeletionAllowed(
  expectedRunIds: readonly string[],
  projection: {
    runs: readonly { id: string; status: string }[];
    runtimeRequests: readonly { status: string }[];
    subagents: readonly { status: string }[];
  },
) {
  const expected = new Set(expectedRunIds);
  const terminal = new Set(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);
  return (
    expectedRunIds.length === projection.runs.length &&
    projection.runs.every((run) => expected.has(run.id) && terminal.has(run.status)) &&
    projection.runtimeRequests.every((request) => request.status !== "pending") &&
    projection.subagents.every((child) => terminal.has(child.status))
  );
}
