// A finished task's compact result in the conversation, and the short catch-up shown on return.
// Both read the service's durable task summary. A recorded output (a registered result preview or
// the worker's own changes) opens directly in the work area, with task details as the fallback;
// replying attaches the exact task so its existing owner follows through.
import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ChevronRightIcon,
  FileDiffIcon,
  FileTextIcon,
  GitPullRequestIcon,
  ListTreeIcon,
  LoaderCircleIcon,
  MessageCircleQuestionIcon,
  PackageCheckIcon,
  PanelRightOpenIcon,
  ReplyIcon,
  XIcon,
} from "@/components/icons";

import type { Agent, PendingInput, Project, WorkSummaryState } from "@/lib/api";
import {
  AWAY_MS,
  acknowledge,
  catchUpEntries,
  catchUpStatus,
  collect,
  observe,
  plainSummary,
  readReturnRecord,
  resume,
  returnKey,
  threadNews,
  writeReturnRecord,
  type CatchUpEntry,
  type OutcomeOutput,
  type ReturnRecord,
  type TaskOutcome,
} from "@/lib/outcomes";
import { present, subscribePresence } from "@/lib/presence";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { preserveEditorFocus } from "@/lib/confirmed-stop";
import { LocalBrowserLink } from "@/components/workbench/local-navigation";
import { StateMark } from "@/components/work-summary";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  useKnownProjects,
  usePendingInputs,
  useStoreSelector,
} from "@/state/selectors";
import { cn } from "@/lib/utils";
import { ProjectFavicon } from "@/components/agent-task";
import type { TaskReport } from "@/lib/chat/worker-update";

const tone: Partial<Record<WorkSummaryState, string>> = {
  "ready-to-test": "text-(--tot-settled)",
  done: "text-(--tot-settled)",
  shipped: "text-(--tot-settled)",
  "needs-input": "text-(--tot-waiting)",
  blocked: "text-(--tot-waiting)",
  failed: "text-destructive",
};

const NO_PENDING: PendingInput[] = [];
const NO_AGENTS: Agent[] = [];
const linkClass =
  "inline-flex h-6 max-w-full items-center gap-1 rounded-md border border-border px-2 text-xs text-foreground/80 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/60";

function OutputButton({
  output,
  onOpen,
}: {
  output: OutcomeOutput;
  onOpen: (output: OutcomeOutput) => Promise<void> | null;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = output.kind === "preview" ? "Open preview" : "View changes";
  return (
    <>
      <Button
        variant="ghost"
        size="icon-xs"
        className="shrink-0 text-muted-foreground"
        disabled={loading}
        title={output.title}
        aria-label={`${label}: ${output.title}`}
        onClick={() => {
          const opening = onOpen(output);
          if (!opening) return;
          setLoading(true);
          setError(null);
          void opening
            .catch((reason: unknown) =>
              setError(reason instanceof Error ? reason.message : "This output could not open."),
            )
            .finally(() => setLoading(false));
        }}
      >
        {loading ? (
          <LoaderCircleIcon aria-hidden className="animate-spin motion-reduce:animate-none" />
        ) : output.kind === "preview" ? (
          <FileTextIcon aria-hidden />
        ) : (
          <FileDiffIcon aria-hidden />
        )}
        <span className="sr-only">{label}</span>
      </Button>
      {error && (
        <p role="alert" className="basis-full text-destructive">
          {error}
        </p>
      )}
    </>
  );
}

export function OutcomeCard({
  outcome,
  onOpen,
  onOpenOutput,
  onReply,
  children,
  project,
}: {
  outcome: TaskOutcome;
  project?: Project;
  onOpen?: () => void;
  onOpenOutput?: (output: OutcomeOutput) => Promise<void> | null;
  onReply?: () => void;
  /** A generated task report. It is the result itself, so it reads below the card, never folded. */
  children?: ReactNode;
}) {
  const output = onOpenOutput ? outcome.output : null;
  const hasDetails = Boolean(
    onOpen ||
    outcome.links.length ||
    (!children && (outcome.changed || outcome.waiting.length || outcome.remaining.length)),
  );
  const title = (
    <>
      {project ? (
        <ProjectFavicon project={project} className="size-4" />
      ) : (
        <StateMark state={outcome.state} className="size-3.5" />
      )}
      <span className="min-w-0 text-ui font-medium text-foreground [overflow-wrap:anywhere]">
        {project && <span className="font-normal text-muted-foreground">{project.title} · </span>}
        {outcome.title}
      </span>
      {hasDetails && (
        <ChevronRightIcon
          aria-hidden
          className="size-3 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/outcome:rotate-90 motion-reduce:transition-none"
        />
      )}
    </>
  );
  const card = (
    <Collapsible
      role="region"
      aria-label={`${outcome.title}: ${outcome.status}`}
      data-slot="task-outcome"
      className="tot-card group/outcome mt-2 min-w-0 px-3 py-2 text-xs"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {hasDetails ? (
          <CollapsibleTrigger asChild>
            <button
              type="button"
              aria-label={`Result details for ${outcome.title}`}
              title={outcome.title}
              className="flex min-h-7 min-w-40 flex-1 items-center gap-2 rounded-md py-1 text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {title}
            </button>
          </CollapsibleTrigger>
        ) : (
          <div className="flex min-h-7 min-w-40 flex-1 items-center gap-2 py-1">{title}</div>
        )}
        <span className="flex max-w-full min-w-0 flex-wrap items-center gap-2 text-xs">
          <span
            className={cn(
              "tot-status-chip whitespace-normal [overflow-wrap:anywhere] before:hidden",
              tone[outcome.state] ?? "text-muted-foreground",
            )}
            title={[outcome.status, outcome.shipment].filter(Boolean).join(" · ")}
          >
            {outcome.status}
          </span>
          {outcome.shipment && (
            <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">
              {outcome.shipment}
            </span>
          )}
        </span>
        {output && onOpenOutput ? (
          <OutputButton output={output} onOpen={onOpenOutput} />
        ) : (
          onOpen && (
            <Button
              variant="ghost"
              size="icon-xs"
              className="shrink-0 text-muted-foreground"
              aria-label={`Open result for ${outcome.title}`}
              onClick={onOpen}
            >
              <PanelRightOpenIcon aria-hidden />
            </Button>
          )
        )}
        {onReply && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="shrink-0 text-muted-foreground"
            aria-label={`Reply about ${outcome.title}`}
            title="Reply about this task"
            onPointerDown={preserveEditorFocus}
            onClick={onReply}
          >
            <ReplyIcon aria-hidden />
          </Button>
        )}
      </div>
      {hasDetails && (
        <CollapsibleContent forceMount className="tot-outcome-details data-[state=closed]:hidden">
          <div className="mt-1.5 flex min-w-0 flex-col gap-2 border-t px-1 pt-2.5 pb-1 text-muted-foreground">
            {!children && (
              <>
                {outcome.changed && <p className="[overflow-wrap:anywhere]">{outcome.changed}</p>}
                {outcome.waiting.length > 0 && (
                  <ul aria-label="Waiting on you" className="flex flex-col gap-1">
                    {outcome.waiting.map((text) => (
                      <li key={text} className="flex min-w-0 items-start gap-1.5">
                        <MessageCircleQuestionIcon
                          aria-hidden
                          className="mt-px size-3.5 shrink-0"
                        />
                        <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {outcome.remaining.length > 0 && (
                  <p className="[overflow-wrap:anywhere]">
                    Still open: {outcome.remaining.join(" · ")}
                  </p>
                )}
              </>
            )}
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {onOpen && (
                <Button
                  variant="ghost"
                  size="xs"
                  className="text-muted-foreground"
                  onClick={onOpen}
                >
                  <ListTreeIcon aria-hidden />
                  Task details
                </Button>
              )}
              {outcome.links.map((link) => (
                <LocalBrowserLink key={link.url} href={link.url} className={linkClass}>
                  {link.kind === "pull-request" ? (
                    <>
                      <GitPullRequestIcon aria-hidden className="size-3 shrink-0" />
                      <span className="sr-only">Pull request {link.title}, </span>
                      <span>{link.label}</span>
                      {link.detail && (
                        <span className="truncate text-muted-foreground">{link.detail}</span>
                      )}
                    </>
                  ) : (
                    <>
                      <PackageCheckIcon aria-hidden className="size-3 shrink-0" />
                      <span className="sr-only">Shipped commit, </span>
                      <span>{link.label}</span>
                    </>
                  )}
                </LocalBrowserLink>
              ))}
            </div>
          </div>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
  return children ? (
    <>
      {card}
      <div data-slot="task-outcome-report" className="mt-2 min-w-0 pr-3 pl-9">
        {children}
      </div>
    </>
  ) : (
    card
  );
}

/** The outcome a conversation message hosts, while that task has one to show. */
/** An earlier report keeps the state it reported then, rather than repeating today's live result. */
export function EarlierReport({
  report,
  runId,
  onReply,
  children,
}: {
  report: TaskReport;
  runId: string | null;
  onReply: () => void;
  children: ReactNode;
}) {
  const outcome: TaskOutcome = {
    taskId: runId ? `report:${runId}` : "historical-report",
    title: plainSummary(report.request, 100) ?? "Result",
    project: "",
    state: report.state,
    status: report.status,
    shipment: report.shipment,
    changed: null,
    waiting: [],
    remaining: [],
    links: [],
    needsYou: report.state === "needs-input",
    output: null,
  };
  return (
    <OutcomeCard outcome={outcome} onReply={onReply}>
      {children}
    </OutcomeCard>
  );
}

// ---- Returning ----------------------------------------------------------------------------------

function useReturnScope() {
  return useStoreSelector((state) =>
    state.loaded && !state.meta?.harnessPending && state.meta?.instanceId && state.agents
      ? returnKey(
          state.meta.instanceId,
          state.meta.coordinator?.session?.threadId ??
            state.meta.connection?.environmentId ??
            "primary",
        )
      : null,
  );
}

const usePresent = () => useSyncExternalStore(subscribePresence, present, () => true);
const HEARTBEAT_MS = 20_000;

/**
 * Which of Tot's threads finished or started waiting while the user was away, from their native
 * run state and open questions. One record per host and conversation
 * lives in local storage, so the main window and the floating composer overlay share the same
 * catch-up: whichever mounts the composer shows it, and a move between them is not an absence.
 * Changes seen while the user is in Tot are acknowledged as they happen. Acknowledgement never
 * closes a thread's own questions.
 */
function useCatchUp() {
  const agents = useStoreSelector((state) => state.agents?.agents ?? NO_AGENTS);
  const pending = usePendingInputs() ?? NO_PENDING;
  const news = useMemo(() => threadNews(agents, pending), [agents, pending]);
  const scope = useReturnScope();
  const here = usePresent();
  const [state, setState] = useState<{ scope: string; record: ReturnRecord } | null>(null);
  const latest = useRef({ news, state });
  useEffect(() => {
    latest.current = { news, state };
  }, [news, state]);
  const commit = useRef((scope: string, record: ReturnRecord) => {
    writeReturnRecord(localStorage, scope, record);
    latest.current = { ...latest.current, state: { scope, record } };
    setState({ scope, record });
  }).current;

  // Open the shared record for this host and conversation, and follow the other document's writes.
  useEffect(() => {
    if (!scope) return;
    commit(scope, resume(readReturnRecord(localStorage, scope), latest.current.news));
    const adopt = (event: StorageEvent) => {
      if (event.key !== scope) return;
      const record = readReturnRecord(localStorage, scope);
      if (!record) return;
      latest.current = { ...latest.current, state: { scope, record } };
      setState({ scope, record });
    };
    window.addEventListener("storage", adopt);
    return () => window.removeEventListener("storage", adopt);
  }, [scope, commit]);

  // An absence starts when no Tot document has focus; a return after AWAY_MS or more collects news.
  const awaySince = useRef<number | null>(null);
  useEffect(() => {
    if (!here) {
      awaySince.current ??= Date.now();
      return;
    }
    const since = awaySince.current;
    awaySince.current = null;
    const current = latest.current.state;
    if (current && since !== null && Date.now() - since >= AWAY_MS) {
      commit(current.scope, collect(current.record, latest.current.news));
    }
  }, [here, commit]);

  // While the user is here, what changes is seen as it happens.
  useEffect(() => {
    // A return can collect news earlier in this same effect pass. Read that committed record,
    // rather than the render's old one, so observing the return does not acknowledge it away.
    const current = latest.current.state;
    if (!current || !here) return;
    const next = observe(current.record, news);
    if (JSON.stringify(next.acked) !== JSON.stringify(current.record.acked))
      commit(current.scope, next);
  }, [state, news, here, commit]);
  // ...and the record notes that they were here, so a later remount is not mistaken for a return.
  const scopeKey = state?.scope;
  useEffect(() => {
    if (!here || !scopeKey) return;
    const beat = () => {
      const current = latest.current.state;
      if (current?.scope === scopeKey) commit(scopeKey, { ...current.record, seenAt: Date.now() });
    };
    beat();
    const timer = setInterval(beat, HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [here, scopeKey, commit]);

  const entries = useMemo(
    () =>
      state?.record.shown?.length
        ? catchUpEntries(news, state.record, new Set(state.record.shown))
        : [],
    [state, news],
  );
  const dismiss = (done: readonly CatchUpEntry[]) => {
    const current = latest.current.state;
    if (current) commit(current.scope, acknowledge(current.record, done));
  };
  return { entries, dismiss, agents };
}

function catchUpDetail(entry: CatchUpEntry, pending: boolean) {
  const { outcome } = entry;
  if (outcome.state === "needs-input")
    return outcome.changed ?? (pending ? "Question below" : (outcome.waiting[0] ?? null));
  return outcome.waiting[0] ? `Needs you · ${outcome.waiting[0]}` : outcome.changed;
}


export function CatchUpPanel({
  entries,
  questionTasks,
  taskProjects,
  onOpen,
  onDismiss,
}: {
  entries: CatchUpEntry[];
  /** Each thread's project, so a row can show that project's icon and name. */
  taskProjects?: ReadonlyMap<string, { id: string | null; title: string }>;
  /** Threads whose questions the pending-input panel already shows in full. */
  questionTasks: ReadonlySet<string>;
  onOpen?: (entry: CatchUpEntry) => void;
  onDismiss: () => void;
}) {
  const discovered = useKnownProjects();
  if (!entries.length) return null;
  const waiting = entries.filter((entry) => entry.outcome.needsYou).length;
  const failed = entries.filter(
    (entry) => !entry.outcome.needsYou && ["failed", "blocked"].includes(entry.outcome.state),
  ).length;
  const finished = entries.length - waiting - failed;
  const summary = [
    waiting && `${waiting} need${waiting === 1 ? "s" : ""} you`,
    finished && `${finished} finished`,
    failed && `${failed} need${failed === 1 ? "s" : ""} attention`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    // Its rows scroll inside a bounded height and it shrinks before the composer does, so the
    // docked composer, the floating overlay and the conversation's last lines stay clear.
    <section
      aria-label="While you were away"
      data-slot="catch-up"
      className="tot-card pointer-events-auto flex min-h-0 min-w-0 shrink flex-col bg-(--tot-composer-surface) p-1 text-xs shadow-(--tot-shadow-popover)"
    >
      <div className="flex min-w-0 shrink-0 items-center gap-2 py-1 pr-0.5 pl-2.5">
        <span className="shrink-0 text-ui font-medium text-foreground">While you were away</span>
        <span className="min-w-0 truncate text-muted-foreground">{summary}</span>
        <Button
          variant="ghost"
          size="icon-xs"
          className="ml-auto text-muted-foreground"
          aria-label="Dismiss catch-up"
          title="Dismiss. Open questions stay on their threads."
          onPointerDown={preserveEditorFocus}
          onClick={onDismiss}
        >
          <XIcon />
        </Button>
      </div>
      <ul className="flex max-h-[clamp(6rem,calc(var(--tot-viewport-height,100svh)*0.28),11rem)] min-h-0 flex-col gap-px overflow-y-auto overscroll-contain">
        {entries.map((entry) => {
          const detail = catchUpDetail(entry, questionTasks.has(entry.id));
          const { outcome } = entry;
          const project = taskProjects?.get(entry.id);
          return (
            <li key={entry.id} className="min-w-0 shrink-0">
              <details className="group/catch-up">
                <summary className="grid cursor-pointer list-none grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 rounded-lg px-2 py-2 outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset [&::-webkit-details-marker]:hidden">
                  {/* The project's icon names the work; the corner badge says how it stands. */}
                  <span className="tot-card-tile relative size-8">
                    {project ? (
                      <ProjectFavicon
                        project={discovered.find((item) => item.id === project.id)}
                        className="size-4"
                      />
                    ) : (
                      <StateMark state={outcome.state} className="size-4" />
                    )}
                    {project && (
                      <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full bg-(--tot-composer-surface)">
                        <StateMark state={outcome.state} className="size-3.5" />
                      </span>
                    )}
                  </span>
                  <span className="min-w-0">
                    <span
                      className="block truncate text-ui leading-5 font-medium text-foreground"
                      title={outcome.title}
                    >
                      {outcome.title}
                    </span>
                    <span className="mt-0.5 flex min-w-0 items-center gap-1.5 leading-4">
                      {project?.title && (
                        <span className="max-w-32 shrink-0 truncate text-muted-foreground">
                          {project.title}
                        </span>
                      )}
                      {project?.title && (
                        <span aria-hidden className="text-muted-foreground">
                          ·
                        </span>
                      )}
                      <span
                        className={cn(
                          "shrink-0 font-medium",
                          tone[outcome.state] ?? "text-muted-foreground",
                        )}
                      >
                        {catchUpStatus(outcome)}
                      </span>
                      {/* The worker's own result summary says what was done, not what was asked. */}
                      {detail && (
                        <>
                          <span aria-hidden className="text-muted-foreground">
                            ·
                          </span>
                          <span className="min-w-0 truncate text-muted-foreground" title={detail}>
                            {detail}
                          </span>
                        </>
                      )}
                    </span>
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/catch-up:rotate-90 motion-reduce:transition-none"
                  />
                </summary>
                <div className="space-y-2 pr-2 pb-2 pl-[3.25rem] text-muted-foreground [overflow-wrap:anywhere]">
                  {outcome.status !== catchUpStatus(outcome) && <p>{outcome.status}</p>}
                  {detail && <p>{detail}</p>}
                  {outcome.waiting.length > 1 && (
                    <ul className="list-disc space-y-1 pl-4">
                      {outcome.waiting.slice(1).map((waiting) => (
                        <li key={waiting}>{waiting}</li>
                      ))}
                    </ul>
                  )}
                  {outcome.shipment && <p>{outcome.shipment}</p>}
                  <div className="flex flex-wrap gap-2">
                    {onOpen && (
                      <Button
                        variant="outline"
                        size="xs"
                        aria-label={`Open thread for ${outcome.title}`}
                        onClick={() => onOpen(entry)}
                      >
                        Open thread
                      </Button>
                    )}
                  </div>
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Shown above whichever composer is mounted, the docked one or the floating overlay, only after a
 * real absence, until dismissed or acted on. Opening goes through this document's navigation; the
 * overlay's navigation hands it to the main window.
 */
export function CatchUp() {
  const { entries, dismiss, agents } = useCatchUp();
  const pending = usePendingInputs() ?? NO_PENDING;
  const navigation = useContext(LocalNavigationContext);
  const key = (agent: (typeof agents)[number]) => `${agent.environmentId ?? ""}:${agent.threadId}`;
  const questionTasks = useMemo(() => {
    const threads = new Set(pending.map((input) => input.threadId));
    return new Set(agents.filter((agent) => threads.has(agent.threadId)).map(key));
  }, [agents, pending]);
  const taskProjects = useMemo(
    () =>
      new Map(
        agents.map((agent) => [key(agent), { id: agent.projectId, title: agent.projectTitle ?? "" }]),
      ),
    [agents],
  );
  return (
    <CatchUpPanel
      entries={entries}
      questionTasks={questionTasks}
      taskProjects={taskProjects}
      onOpen={
        navigation
          ? (entry) => {
              dismiss([entry]);
              const agent = agents.find((item) => key(item) === entry.id);
              if (agent)
                navigation.thread(agent.threadId, agent.environmentId ?? undefined, agent);
            }
          : undefined
      }
      onDismiss={() => dismiss(entries)}
    />
  );
}
