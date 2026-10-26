import { isShippedRelease } from "@/lib/release";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { ChevronDownIcon, RefreshCwIcon, SquareIcon } from "@/components/icons";

import {
  getJson,
  post,
  relativeTime,
  terminalStatuses,
  type Agent,
  type Work,
  type Worker,
} from "@/lib/api";
import { share } from "@/state/share";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { SurfaceHeader } from "./surface-header";
import { useSurfaceActive } from "./surface-active";
import {
  useAgentList,
  useDiscoveryProjects,
  usePullRequests,
  useReleases,
} from "@/state/selectors";
import { cn } from "@/lib/utils";
import { confirmedStop } from "@/lib/confirmed-stop";
import { providerLabel } from "@/lib/provider-label";
import { AgentElapsed } from "@/components/agent-task";
import { Markdown } from "@/components/markdown";
import { ProviderIcon } from "@/components/provider-icon";
import { PullRequestCard } from "@/components/pull-request-card";
import { ReleaseCard } from "@/components/release-card";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { isExecuting, needsWorkVerification } from "../../../../src/work-execution";
import { keyedItems } from "@/lib/list-keys";

/** How one station of the assignment reads: finished, in motion, waiting on someone, failed, or not reached. */
type Mark = "done" | "live" | "waiting" | "failed" | "idle";

const liveWorker = new Set(["preparing", "queued", "starting", "running"]);
const failedStatus = new Set(["failed", "interrupted", "cancelled", "rolled_back", "blocked"]);

function statusWords(status: string) {
  return status.replaceAll("_", " ");
}

function teamMark(workers: Worker[]): Mark {
  if (!workers.length) return "idle";
  if (workers.some((worker) => worker.status === "waiting")) return "waiting";
  if (workers.some((worker) => liveWorker.has(worker.status))) return "live";
  if (workers.some((worker) => failedStatus.has(worker.status))) return "failed";
  return "done";
}

/** Station states come only from recorded fields; nothing is inferred beyond them. */
function assignmentMarks(work: Work, delivery: { prs: number; merged: boolean; releases: number }) {
  const settled = terminalStatuses.has(work.status);
  const team = teamMark(work.workers ?? []);
  const planning = work.execution?.phase === "running" && !(work.workers ?? []).length;
  return {
    request: "done" as Mark,
    plan: planning ? "live" : work.activity.length ? "done" : settled ? "done" : ("idle" as Mark),
    team,
    outcome:
      (work.error && !work.result) ||
      (failedStatus.has(work.outcome?.status ?? work.status) && settled)
        ? "failed"
        : work.status === "waiting" || work.execution?.phase === "waiting"
          ? "waiting"
          : settled
            ? "done"
            : work.execution?.phase === "reporting"
              ? "live"
              : ("idle" as Mark),
    delivery:
      delivery.releases || delivery.merged ? "done" : delivery.prs ? "live" : ("idle" as Mark),
  };
}

function Station({
  mark,
  title,
  meta,
  children,
  last,
}: {
  mark: Mark;
  title: string;
  meta?: ReactNode;
  children: ReactNode;
  last?: boolean;
}) {
  return (
    <li
      className="tot-station relative grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3"
      data-mark={mark}
    >
      {/* The rail connects stations; its fill shows how far the assignment has come. */}
      {!last && (
        <span
          aria-hidden
          className="tot-station-rail absolute top-6 bottom-0 left-[0.6875rem] w-0.5"
        />
      )}
      <span
        aria-hidden
        className="tot-station-node relative z-10 mt-1 size-4 justify-self-center rounded-full"
      />
      <div className="flex min-w-0 flex-col gap-2 pb-7">
        <h3 className="flex flex-wrap items-baseline gap-x-2 text-ui leading-6 font-semibold">
          {title}
          <span className="sr-only">: {markLabel[mark]}</span>
          {meta && <span className="text-xs font-normal text-muted-foreground">{meta}</span>}
        </h3>
        {children}
      </div>
    </li>
  );
}

const markLabel: Record<Mark, string> = {
  done: "done",
  live: "in progress",
  waiting: "waiting for input",
  failed: "needs attention",
  idle: "not reached yet",
};

function Quiet({ children }: { children: ReactNode }) {
  return <p className="text-ui text-muted-foreground">{children}</p>;
}

function ActivityList({ work }: { work: Work }) {
  const [all, setAll] = useState(false);
  const labels: Record<string, string> = {
    command_execution: "Command",
    file_change: "File change",
    dynamic_tool: "Tool activity",
    notification: "Runtime event",
    context_compaction: "Context compacted",
  };
  const publicItems = work.activity.filter((item) => item.type && labels[item.type]);
  const items = all ? publicItems : publicItems.slice(-4);
  if (!publicItems.length) return <Quiet>No public coordinator activity recorded yet.</Quiet>;
  return (
    <ol className="flex flex-col gap-2.5">
      {publicItems.length > items.length && (
        <li>
          <Button variant="ghost" size="xs" onClick={() => setAll(true)}>
            Show {publicItems.length - items.length} earlier
          </Button>
        </li>
      )}
      {keyedItems(
        items,
        (item) => item.itemId ?? `${item.type}\u0000${item.createdAt ?? ""}\u0000${item.title}`,
      ).map(({ key, item }) => (
        <li key={key} className="flex items-center gap-2 text-xs">
          <span>{labels[item.type!]}</span>
          {item.status && /^[a-zA-Z_-]{1,40}$/.test(item.status) && (
            <span className="text-muted-foreground">{item.status.replaceAll("_", " ")}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

function workerAgent(worker: Worker, known: Agent | undefined): Agent {
  return (
    known ?? {
      threadId: worker.threadId,
      environmentId: worker.environmentId,
      title: worker.title,
      projectId: worker.projectId ?? null,
      projectTitle: worker.projectTitle ?? null,
      providerInstanceId: worker.providerInstanceId ?? null,
      driverKind: worker.driverKind ?? null,
      model: worker.model ?? null,
      status: worker.status,
      updatedAt: null,
      startedAt: worker.startedAt ?? null,
      requestedAt: null,
      runId: worker.runId ?? null,
      parentThreadId: null,
      ownedByTot: true,
    }
  );
}

function TeamList({
  workers,
  agents,
  onOpenAgent,
}: {
  workers: Worker[];
  agents: Agent[];
  onOpenAgent: (agent: Agent) => void;
}) {
  if (!workers.length) return <Quiet>T3 reports no worker threads for this assignment.</Quiet>;
  return (
    <ul className="-mx-2 flex flex-col">
      {workers.map((worker) => {
        const known = agents.find(
          (agent) =>
            agent.threadId === worker.threadId &&
            (!worker.environmentId || agent.environmentId === worker.environmentId),
        );
        // A role appears only when T3 reported one for this thread.
        const role = known?.role;
        return (
          <li key={worker.threadId}>
            <button
              type="button"
              onClick={() => onOpenAgent(workerAgent(worker, known))}
              aria-label={`Open ${worker.title}, ${statusWords(worker.status)}`}
              className="grid w-full grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-2 rounded-lg px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <ProviderIcon
                driverKind={worker.driverKind ?? null}
                label={providerLabel(worker.driverKind ?? null)}
                className="size-4"
              />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-ui">{worker.title}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {[
                    providerLabel(worker.driverKind ?? null),
                    worker.model,
                    role,
                    worker.projectTitle,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </span>
              </span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                <span
                  className="tot-worker-dot size-1.5 rounded-full"
                  data-status={worker.status}
                  aria-hidden
                />
                <span>{statusWords(worker.status)}</span>
                <span className="min-w-[3.25rem] text-right">
                  <AgentElapsed
                    status={worker.status}
                    startedAt={worker.startedAt}
                    completedAt={worker.completedAt}
                  />
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function OutcomeBody({ work, name }: { work: Work; name: string }) {
  const outcome = work.outcome;
  if (!outcome && !work.result && !work.error)
    return (
      <Quiet>
        {terminalStatuses.has(work.status)
          ? "No result was recorded."
          : `${name} reports the outcome here when the work settles.`}
      </Quiet>
    );
  return (
    <div className="flex flex-col gap-3">
      {work.error && (
        <p role="alert" className="text-ui text-destructive">
          {work.error}
        </p>
      )}
      {work.result && <Markdown text={work.result} className="text-ui" />}
      {/* Reported completion and inspectable evidence stay visibly separate. */}
      {outcome?.evidence ? (
        <div className="flex flex-col gap-1 border-l-2 border-[var(--tot-settled)] pl-3">
          <span className="text-xs font-medium">Evidence</span>
          <p className="text-ui whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">
            {outcome.evidence}
          </p>
        </div>
      ) : (
        outcome && <Quiet>No inspectable evidence was recorded with this outcome.</Quiet>
      )}
    </div>
  );
}

/**
 * The snapshot carries only the latest few activity entries, trimmed. This loads the assignment's
 * full record and shows it in place of the snapshot once it arrives. An older service has no such
 * route; the snapshot then stays.
 */
function useWorkDetail(snapshot: Work) {
  const active = useSurfaceActive();
  const [detail, setDetail] = useState<{ id: string; stamp: string; work: Work } | null>(null);
  const stamp = `${snapshot.updated_at}:${snapshot.status}`;
  useEffect(() => {
    if (!active) return;
    let stale = false;
    getJson<Work>(`/api/work/${encodeURIComponent(snapshot.id)}`).then(
      (work) => {
        if (!stale && work?.id === snapshot.id)
          setDetail((previous) => ({
            id: snapshot.id,
            stamp,
            work: share(previous?.id === snapshot.id ? previous.work : null, work),
          }));
      },
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [snapshot.id, stamp, active]);
  // The detail supplies the full texts and activity. Status, workers and execution stay the live snapshot's.
  if (detail?.id !== snapshot.id) return snapshot;
  const full = detail.work;
  return {
    ...snapshot,
    request: full.request ?? snapshot.request,
    ...(detail.stamp === stamp
      ? { result: full.result ?? snapshot.result, activity: full.activity ?? snapshot.activity }
      : {}),
  };
}

function AssignmentActions({
  work,
  workers,
  projectId,
  verify,
  executing,
  busy,
  onRun,
  onOpenProject,
}: {
  work: Work;
  workers: Worker[];
  projectId: string | undefined;
  verify: boolean;
  executing: boolean;
  busy: "stop" | "reconcile" | null;
  onRun: (kind: "stop" | "reconcile") => void;
  onOpenProject: (projectId: string, threadId?: string) => void;
}) {
  const localNavigation = useContext(LocalNavigationContext);
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => localNavigation?.activity(work.id)}>
        Tot activity
      </Button>
      {projectId && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            onOpenProject(
              projectId,
              workers.find((worker) => worker.projectId === projectId)?.threadId,
            )
          }
        >
          Changes
        </Button>
      )}
      {verify && (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy !== null}
          onClick={() => onRun("reconcile")}
        >
          {busy === "reconcile" ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <RefreshCwIcon data-icon="inline-start" />
          )}
          Reconcile
        </Button>
      )}
      {executing && (
        <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => onRun("stop")}>
          {busy === "stop" ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <SquareIcon data-icon="inline-start" className="fill-current" />
          )}
          Stop
        </Button>
      )}
    </>
  );
}

function RequestStation({ work, mark }: { work: Work; mark: Mark }) {
  const [open, setOpen] = useState(false);
  const long = work.request.length > 280 || work.request.split("\n").length > 5;
  return (
    <Station mark={mark} title="Request" meta={relativeTime(work.created_at)}>
      <p
        className={cn(
          "text-ui leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]",
          !open && long && "line-clamp-5",
        )}
      >
        {work.request}
      </p>
      {long && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="flex w-fit items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ChevronDownIcon
            className={cn(
              "size-3 transition-transform motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
          {open ? "Show less" : "Show all"}
        </button>
      )}
    </Station>
  );
}

function DeliveryBody({
  prs,
  releases,
}: {
  prs: ReturnType<typeof usePullRequests>;
  releases: ReturnType<typeof useReleases>;
}) {
  if (!prs.length && !releases.length)
    return <Quiet>No pull request or release is recorded for this assignment.</Quiet>;
  return (
    <div className="flex flex-col gap-3">
      {prs.map((pr) => (
        <PullRequestCard key={pr.id} pr={pr} />
      ))}
      {releases.map((release) => (
        <ReleaseCard key={release.id} release={release} />
      ))}
    </div>
  );
}

export function WorkAssignment({
  work: snapshot,
  name,
  onOpenAgent,
  onOpenProject,
  onError,
}: {
  work: Work;
  name: string;
  onOpenAgent: (agent: Agent) => void;
  onOpenProject: (projectId: string, threadId?: string) => void;
  onError: (message: string) => void;
}) {
  const work = useWorkDetail(snapshot);
  const [busy, setBusy] = useState<"stop" | "reconcile" | null>(null);
  const agents = useAgentList();
  const project = useDiscoveryProjects().find((item) => item.id === work.project_id);
  const prs = usePullRequests().filter((pr) => pr.workId === work.id);
  const releases = useReleases().filter(
    (release) => release.workId === work.id && isShippedRelease(release),
  );
  const marks = assignmentMarks(work, {
    prs: prs.length,
    merged: prs.some((pr) => pr.state?.toLowerCase() === "merged"),
    releases: releases.length,
  });
  const workers = work.workers ?? [];
  const executing = isExecuting(work) && Boolean(work.run_id);
  const verify = needsWorkVerification(work) || Boolean(work.error && !work.result);

  async function run(kind: "stop" | "reconcile") {
    setBusy(kind);
    try {
      if (kind === "stop")
        await confirmedStop("/api/interrupt", { workId: work.id, runId: work.run_id! });
      else await post("/api/reconcile", {});
    } catch (error) {
      onError(error instanceof Error ? error.message : "The request failed.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <article aria-labelledby={`assignment-${work.id}`} className="flex h-full min-h-0 flex-col">
      <SurfaceHeader
        title={work.request.split("\n")[0] || "Attachment request"}
        titleId={`assignment-${work.id}`}
        actions={
          <AssignmentActions
            work={work}
            workers={workers}
            projectId={project?.id}
            verify={verify}
            executing={executing}
            busy={busy}
            onRun={(kind) => void run(kind)}
            onOpenProject={onOpenProject}
          />
        }
      />
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/70 px-3 py-2 text-ui-xs text-muted-foreground">
        <span
          className="tot-status-pill"
          data-mark={marks.outcome === "idle" ? (executing ? "live" : "idle") : marks.outcome}
        >
          {statusWords(work.status)}
        </span>
        {project ? (
          <button
            className="focus-ring rounded-sm hover:text-foreground"
            onClick={() => onOpenProject(project.id)}
          >
            {project.title}
          </button>
        ) : (
          <span>Workspace</span>
        )}
        <span>Requested {relativeTime(work.created_at)}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-5">
        <ol
          aria-label="How this assignment is progressing"
          className="mx-auto flex max-w-2xl flex-col"
        >
          <RequestStation work={work} mark={marks.request} />
          <Station mark={marks.plan} title="Plan and progress" meta={`${name}, coordinating in T3`}>
            <ActivityList work={work} />
          </Station>
          <Station
            mark={marks.team}
            title="Team"
            meta={
              workers.length
                ? `${workers.length} ${workers.length === 1 ? "thread" : "threads"} in T3`
                : undefined
            }
          >
            <TeamList workers={workers} agents={agents} onOpenAgent={onOpenAgent} />
          </Station>
          <Station
            mark={marks.outcome}
            title="Outcome"
            meta={work.outcome?.status ? statusWords(work.outcome.status) : undefined}
          >
            <OutcomeBody work={work} name={name} />
          </Station>
          <Station mark={marks.delivery} title="Delivery" last>
            <DeliveryBody prs={prs} releases={releases} />
          </Station>
        </ol>
      </div>
    </article>
  );
}
