type Run = { id: string; status: string; startedAt: unknown };
type Question = { kind: string; responseCapability?: { type: string } };

export function isProjectWorkerThread(thread: {
  lineage: { relationshipToParent: string | null; parentThreadId: string | null };
}) {
  return thread.lineage.relationshipToParent === "subagent" &&
    thread.lineage.parentThreadId?.startsWith("tot-project-bot:") === true;
}

export function isAsyncUserQuestion(request: Question) {
  return request.kind === "user_input" && request.responseCapability?.type === "message";
}

export function isSupersededWorkerQuestion(
  request: Question,
  runs: readonly Run[],
  latest: Run | null | undefined,
  ownerRunId: string | null | undefined,
) {
  return isAsyncUserQuestion(request) && latest?.startedAt != null &&
    ownerRunId !== latest.id &&
    runs.some((run) => run.id === ownerRunId && run.status === "completed");
}
