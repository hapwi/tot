const executing = new Set(["preparing", "starting", "running"]);
const live = new Set([...executing, "queued", "waiting"]);
type Run = {
  runId?: string | null;
  status: string;
  purpose?: "request" | "report";
  observedAt?: string;
};
type Work = { status: string; run_id?: string | null; workers?: Run[] };
export type WorkExecution = {
  phase: "running" | "reporting" | "waiting" | "queued" | "idle" | "unknown";
  coordinator: Run | null;
};

export function workExecution(work: Work, observation: Run | null = null): WorkExecution {
  const coordinator = observation?.runId === work.run_id ? observation : null;
  const workers = work.workers ?? [];
  const runs = [...workers, ...(coordinator ? [coordinator] : [])].filter((run) => run.runId);
  const active = runs.find((run) => executing.has(run.status));
  const phase = active
    ? active === coordinator && coordinator?.purpose === "report"
      ? "reporting"
      : "running"
    : runs.some((run) => run.status === "waiting")
      ? "waiting"
      : runs.some((run) => run.status === "queued")
        ? "queued"
        : runs.some((run) => run.status === "unverified") ||
            workers.some((run) => !run.runId) ||
            (!coordinator &&
              (live.has(work.status) ||
                ["saved", "sending", "recovering", "waiting_for_workers"].includes(work.status)))
          ? "unknown"
          : "idle";
  return { phase, coordinator };
}
export function needsWorkVerification(work: Work & { execution?: WorkExecution }) {
  return (
    work.execution?.phase === "unknown" &&
    Boolean(
      work.run_id || work.workers?.length || !["saved", "sending", "queued"].includes(work.status),
    )
  );
}
export function hasLiveExecution(work: { execution?: WorkExecution }) {
  return Boolean(
    work.execution && ["running", "reporting", "waiting", "queued"].includes(work.execution.phase),
  );
}
export function isExecuting(work: { execution?: WorkExecution }) {
  return Boolean(work.execution && ["running", "reporting"].includes(work.execution.phase));
}
export function isAgentExecuting(agent: { status: string; runId?: string | null }) {
  return Boolean(agent.runId && executing.has(agent.status));
}
const settled = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
  "blocked",
]);
/** The one answer to "is Tot working right now": a coordinator or tracked worker run actually executing on
 * unsettled work, or an executing T3 run Tot owns. Queued, waiting, saved, stopped and historical work never count. */
export function isTotWorking(
  works: { status: string; execution?: WorkExecution }[],
  agents: { status: string; runId?: string | null; ownedByTot?: boolean }[] = [],
  chat?: {
    ready: boolean;
    runs: readonly { status: string }[];
    session?: { state: string; activeRunId?: string | null } | null;
  },
) {
  return (
    // The hydrated native stream owns chat activity; saved work cannot resurrect a finished turn.
    (chat
      ? chat.runs.some((run) => executing.has(run.status) || run.status === "queued") ||
        (!chat.ready && chat.session?.state === "running" && Boolean(chat.session.activeRunId))
      : works.some((work) => !settled.has(work.status) && isExecuting(work))) ||
    agents.some((agent) => agent.ownedByTot === true && isAgentExecuting(agent))
  );
}
