// Compact status presentation follows T3's ProviderSubagentBar (MIT; vendor/t3/LICENSE).
// Tot keeps each independent task visible without exposing private child transcripts.
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { usePersonas, type PersonaSummary } from "@/lib/act-as";
import { PersonaIcon } from "@/components/act-as";
import { MessageCircleIcon, PauseIcon, PlayIcon } from "@/components/icons";
import { useDirectChat } from "./chat-context";
import { useAgentList, useAgentsError, useDiscoveryProjects } from "@/state/selectors";
import { useWarmThread } from "@/hooks/use-native-thread";
import { ProviderIcon } from "@/components/provider-icon";
import { Companion } from "@/components/companion";
import { AgentElapsed, ProjectFavicon } from "@/components/agent-task";
import { Spinner } from "@/components/ui/spinner";
import type { Agent } from "@/lib/api";
import { confirmedStop, preserveEditorFocus } from "@/lib/confirmed-stop";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { useTotStore } from "@/state/tot-store";
import { usePreferences } from "@/components/preferences";
import { providerLabel } from "@/lib/provider-label";
import {
  backgroundActivity,
  activityWorking,
  groupBackgroundActivity,
  personaThreadAgents,
  waitingForDelegation,
  type BackgroundActivityItem,
} from "@/lib/chat/background-activity";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { ActivityPresentation } from "@/lib/chat/activity-presentation";
import { useCompanionMood } from "@/hooks/use-companion-mood";
import type { CompanionMood } from "@/lib/companion-mood";
import { chatNeedsInput } from "../../../../src/chat/request-state";
import { chatWorking, foregroundChatRun } from "@/lib/chat/session";
import { WorkingCard, useLingeringCard } from "./working-indicator";
import { workStartedAt } from "@/lib/chat/work-started";
import { personaThreadAgent } from "@/lib/native-thread-agent";
import { personaActivityPill, personaActivityThreads, personaActivityWorkers, personaThreads } from "@/lib/persona-presentation";

const subscribeNothing = () => () => {};
const noChat = () => null;

/** Subscriptions live here, so activity never ticks or re-renders the shell or editor. */
export function BackgroundActivity() {
  const store = useTotStore();
  const navigation = useContext(LocalNavigationContext);
  const session = useDirectChat();
  const chat = useSyncExternalStore(
    session?.subscribe ?? subscribeNothing,
    session?.getState ?? noChat,
    session?.getState ?? noChat,
  );
  const agents = useAgentList();
  const projects = useDiscoveryProjects();
  const agentsError = useAgentsError();
  const { animate, prefs } = usePreferences();
  const name = prefs.nickname.trim() || "Tot";
  const { projection, run, local, rows } = chatActivityRows({
    chat,
    session,
    agents,
    projects,
    agentsLive: !agentsError,
    name,
  });
  // Tot's run is waiting on the user's approval or answer, not working.
  const incoming = local
    ? (chat?.pending?.command.messageId ?? chat?.accepted?.messageId)
    : undefined;
  const personas = usePersonas();
  const awaiting = chatNeedsInput(projection, incoming);
  const coordinator = rows.find((row) => row.id.startsWith("coordinator:"));
  const foregroundWorking = Boolean(coordinator && (run || local) && !awaiting);
  const internalWork = rows.some((row) => row.id.startsWith("child:") && row.spinning);
  const working = activityWorking({
    foregroundWorking: foregroundWorking || internalWork,
    rows,
    personas,
  });
  const mood = useCompanionMood(working.tot || working.personas);
  return (
    <>
      {/* Tot's own card always comes first, ahead of project work. */}
      <BackgroundActivityWorkingCard sectionState={{ working, name, run, chat, animate, mood }} />
      {personas.map((persona) => (
        <PersonaActivityCard
          key={`act-as:${persona.id}`}
          persona={persona}
          agents={agents}
          environmentId={session?.environmentId}
          animate={animate}
        />
      ))}
      <BackgroundActivityCards
        rows={rows.filter(
          (row) =>
            !row.id.startsWith("coordinator:") && !(row.id.startsWith("child:") && row.spinning),
        )}
        animate={animate}
        name={name}
        awaiting={awaiting}
        mood={mood}
        onOpenAgent={(agent) =>
          navigation?.thread(agent.threadId, agent.environmentId ?? undefined, agent)
        }
        onAgentAction={async (agent) => {
          if (!agent.runId) return;
          const input = {
            threadId: agent.threadId,
            runId: agent.runId,
            ...(agent.environmentId ? { environmentId: agent.environmentId } : {}),
          };
          if (agent.resumable) {
            await store.resumeAgent(agent);
            return;
          }
          await confirmedStop("/api/agent/stop", input);
          await Promise.all([store.loadAgents(), store.refresh()]);
        }}
      />
    </>
  );
}

const personaThreadRow =
  "flex min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function PersonaActivityCard({
  persona,
  agents,
  environmentId,
  animate,
}: {
  persona: PersonaSummary;
  agents: Agent[];
  environmentId?: string;
  animate: boolean;
}) {
  const navigation = useContext(LocalNavigationContext);
  const [open, setOpen] = useState(false);
  const roots = persona.projectBot ? personaThreads(persona) : personaActivityThreads(persona);
  const activeWorkers = personaActivityWorkers(persona.workers);
  const children = environmentId
    ? [
        ...new Map(
          roots
            .flatMap((root) => personaThreadAgents(agents, root.threadId, environmentId))
            .map((agent) => [agent.threadId, agent]),
        ).values(),
      ]
    : [];
  const workers = new Map(activeWorkers.map((worker) => [worker.threadId, worker]));
  for (const agent of children)
    workers.set(agent.threadId, {
      threadId: agent.threadId,
      title: agent.title,
      status: agent.status,
      runId: agent.runId ?? workers.get(agent.threadId)?.runId,
      startedAt: agent.startedAt ?? workers.get(agent.threadId)?.startedAt,
      driverKind: agent.driverKind ?? workers.get(agent.threadId)?.driverKind,
    });
  const { active: working, needsInput, waiting, count, singleStartedAt } = personaActivityPill(
    roots,
    [...workers.values()],
    persona.projectBot,
  );
  const card = useLingeringCard(working, animate);
  if (!card.mounted) return null;
  const label = `${persona.name} ${needsInput ? "needs you" : waiting ? "is waiting for workers" : "is working"}`;
  const visit = (threadId: string) => {
    setOpen(false);
    const worker = workers.get(threadId);
    const fallback = environmentId
      ? personaThreadAgent(
          { ...persona, ...roots.find((root) => root.threadId === threadId), threadId },
          environmentId,
        )
      : undefined;
    const agent = children.find((agent) => agent.threadId === threadId) ??
      (fallback && worker
        ? {
            ...fallback,
            title: worker.title,
            status: worker.status,
            projectId: persona.projectId ?? null,
            projectTitle: persona.name,
            startedAt: worker.startedAt ?? null,
            runId: worker.runId ?? null,
          }
        : fallback);
    navigation?.thread(threadId, environmentId, agent);
  };
  return (
    <div
      data-slot="tot-working-card"
      data-state={card.open ? "open" : "closed"}
      data-motion={animate ? "on" : "off"}
      className="tot-working-card grid shrink-0"
      aria-hidden={!card.open || undefined}
    >
      <div className="flex min-w-0 overflow-hidden">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={`View ${persona.name} threads`}
              tabIndex={card.open ? undefined : -1}
              disabled={!working || !environmentId || !navigation}
              className="tot-card inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg pr-2.5 pl-0.5 text-ui-xs whitespace-nowrap enabled:hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <PersonaIcon persona={persona} className="ml-px size-5 rounded-md" />
              <span
                role="status"
                className={needsInput ? "text-(--tot-waiting)" : "text-foreground/80"}
              >
                {label}
              </span>
              {singleStartedAt && (
                <AgentElapsed status="running" startedAt={singleStartedAt} />
              )}
              {count > 1 && (
                <span className="text-muted-foreground tabular-nums">
                  {count}
                </span>
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" side="top" className="w-72 max-w-[calc(100vw-2rem)] max-h-72 gap-1 overflow-y-auto p-1.5" aria-label={`${persona.name} threads`}>
            {roots.map((root) => (
              <button
                key={root.threadId}
                type="button"
                onClick={() => visit(root.threadId)}
                className={cn(
                  personaThreadRow,
                  persona.projectBot &&
                    "mb-0.5 bg-foreground/7 shadow-sm ring-1 ring-inset ring-foreground/12 hover:bg-foreground/16 focus-visible:bg-foreground/16",
                )}
              >
                <PersonaIcon persona={persona} className="size-6 shrink-0 rounded-md" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate text-ui font-medium" title={root.title || persona.name}>
                      {persona.projectBot ? persona.name : root.title || persona.name}
                    </span>
                    {persona.projectBot && <span className="shrink-0 text-ui-xs text-muted-foreground">Project bot</span>}
                  </span>
                  <span className={cn("flex items-baseline gap-2 text-ui-xs", root.attention ? "text-(--tot-waiting)" : "text-muted-foreground")}>
                    {root.attention ? "Waiting for your response" : root.waitingForWorkers ? "Waiting for worker results" : root.working ? "Working" : "Idle"}
                    {root.working && !root.attention && root.startedAt && (
                      <AgentElapsed status="running" startedAt={root.startedAt} />
                    )}
                  </span>
                </span>
              </button>
            ))}
            {[...workers.values()].map((worker) => {
              const driver = worker.driverKind;
              return (
              <button
                key={worker.threadId}
                type="button"
                onClick={() => visit(worker.threadId)}
                className={personaThreadRow}
              >
                <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
                  {driver ? <ProviderIcon driverKind={driver} label={providerLabel(driver)} /> : <MessageCircleIcon aria-hidden className="size-4" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui" title={worker.title}>{worker.title}</span>
                  <span className="flex items-baseline gap-2 text-ui-xs capitalize text-muted-foreground">
                    {worker.status}
                    {worker.status === "running" && worker.startedAt && (
                      <AgentElapsed status={worker.status} startedAt={worker.startedAt} />
                    )}
                  </span>
                </span>
              </button>
              );
            })}
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}

type AgentActions = {
  onAgentAction?: (agent: Agent) => Promise<void>;
  onOpenAgent?: (agent: Agent) => void;
};

export function BackgroundActivityCards({
  rows,
  animate,
  name,
  awaiting = false,
  mood,
  onAgentAction,
  onOpenAgent,
}: {
  rows: BackgroundActivityItem[];
  animate: boolean;
  name: string;
  /** The compact Tot looks to the user while its run waits on them. */
  awaiting?: boolean;
  mood?: CompanionMood;
} & AgentActions) {
  const [presentation] = useState(() => new ActivityPresentation());
  const [shown, setShown] = useState(rows);
  const latest = useRef(rows);
  useLayoutEffect(() => {
    latest.current = rows;
  }, [rows]);
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      setShown(presentation.update(latest.current, Date.now()));
      const deadline = presentation.nextRemoval();
      if (deadline !== null) timer = setTimeout(update, Math.max(0, deadline - Date.now()));
    };
    update();
    return () => clearTimeout(timer);
  }, [rows, presentation]);
  if (!shown.length) return null;
  return (
    <section aria-label="Background activity" data-slot="background-activity" className="contents">
      <ul className="contents">
        {groupBackgroundActivity(shown).map((group) => (
          <ActivityCard
            key={group.id}
            row={group.row}
            members={group.members}
            animate={animate}
            name={name}
            awaiting={awaiting}
            mood={mood}
            onAgentAction={onAgentAction}
            onOpenAgent={onOpenAgent}
          />
        ))}
      </ul>
    </section>
  );
}

function ActivityCard({
  row,
  members,
  animate,
  name,
  awaiting,
  mood,
  onAgentAction,
  onOpenAgent,
}: {
  row: BackgroundActivityItem;
  members: BackgroundActivityItem[];
  animate: boolean;
  name: string;
  awaiting: boolean;
  mood?: CompanionMood;
} & AgentActions) {
  const label = row.label;
  const warm = useWarmThread();
  const [pending, setPending] = useState<string | null>(null);
  const pendingRef = useRef<string | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    for (const member of members.slice(0, 2)) if (member.agent) warm(member.agent);
  }, [open, members, warm]);
  const act = async (member: BackgroundActivityItem) => {
    if (!member.agent || !onAgentAction || pendingRef.current) return;
    pendingRef.current = member.id;
    setPending(member.id);
    setError("");
    try {
      await onAgentAction(member.agent);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update this agent.");
    } finally {
      pendingRef.current = null;
      setPending(null);
    }
  };
  const control = (member: BackgroundActivityItem, inline = false) =>
    member.agent &&
    onAgentAction && <ActivityCardDetails sectionState={{ pending, member, act, inline }} />;
  return (
    <li className="flex shrink-0 list-none flex-col items-start gap-1">
      <div className="inline-flex h-7 min-w-0 items-center tot-card rounded-lg">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={!row.project && !row.agent}
              className="tot-activity-card relative inline-flex h-full min-w-0 max-w-[min(22rem,calc(100vw-12rem))] shrink-0 items-center gap-1.5 rounded-lg px-2 text-ui-xs transition-colors enabled:hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none!"
              data-motion={animate ? "on" : "off"}
              title={members
                .map((member) =>
                  [member.title, member.model, member.detail].filter(Boolean).join("\n"),
                )
                .join("\n\n")}
            >
              <ActivityCardDetails2 sectionState={{ row, mood, awaiting, name }} />
              <span
                role="status"
                aria-label={`${name}, ${row.project?.title ?? row.title}: ${row.label}${members.length > 1 ? `, ${members.length} threads` : ""}`}
                className={cn(
                  "min-w-0 truncate",
                  row.attention ? "text-(--tot-waiting)" : "text-foreground/80",
                )}
              >
                <span
                  className={cn("block truncate", !row.attention && "tot-activity-text")}
                  data-motion={members.some((member) => member.spinning) && animate ? "on" : "off"}
                >
                  {label}
                </span>
              </span>
              {members.length > 1 && (
                <span className="shrink-0 text-ui-2xs text-muted-foreground tabular-nums">
                  {members.length}
                </span>
              )}
              {<ActivityCardElapsedTime sectionState={{ row, members, animate }} />}
            </button>
          </PopoverTrigger>
          {(row.project || row.agent) && (
            <ActivityCardContent
              sectionState={{ row, members, onOpenAgent, warm, setOpen, control }}
            />
          )}
        </Popover>
        {members.length === 1 && control(row, true)}
      </div>
      {error && (
        <p role="alert" className="max-w-72 text-xs text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}

function elapsedLabel(since: number) {
  const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** A quiet running clock. It writes its own text each second, so the pill never re-renders for it. */
function ElapsedTime({ since }: { since: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const update = () => {
      if (ref.current) ref.current.textContent = elapsedLabel(since);
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [since]);
  return (
    <span
      ref={ref}
      aria-hidden
      title="Time working"
      className="shrink-0 text-ui-2xs text-muted-foreground/80 tabular-nums"
    >
      {elapsedLabel(since)}
    </span>
  );
}

function ActivityCardContent({
  sectionState,
}: {
  sectionState: {
    row: Parameters<typeof ActivityCard>[0]["row"];
    members: Parameters<typeof ActivityCard>[0]["members"];
    onOpenAgent: Parameters<typeof ActivityCard>[0]["onOpenAgent"];
    warm: ReturnType<typeof useWarmThread>;
    setOpen: import("react").Dispatch<import("react").SetStateAction<boolean>>;
    control: (
      member: BackgroundActivityItem,
      inline?: boolean,
    ) => import("react").JSX.Element | undefined;
  };
}) {
  const { row, members, onOpenAgent, warm, setOpen, control } = sectionState;
  return (
    <PopoverContent
      side="top"
      align="start"
      className="w-80 max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0"
      aria-label={`${row.project?.title ?? "Workspace"} threads`}
    >
      <div className="flex h-9 items-center gap-1.5 border-b border-border px-3">
        <span className="min-w-0 truncate text-sm font-medium">
          {row.project?.title ?? "Workspace"}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {members.length === 1 ? "1 thread" : `${members.length} threads`}
        </span>
      </div>
      <ul className="flex max-h-64 flex-col gap-px overflow-y-auto p-1">
        {members.map((member) => (
          <li
            key={member.id}
            className="flex items-center gap-2.5 rounded-md py-1.5 pr-1 pl-2 transition-colors hover:bg-accent"
          >
            <ProviderIcon
              driverKind={member.driver}
              label={providerLabel(member.driver)}
              className="mt-0.5 size-3.5 shrink-0"
            />
            <div className="min-w-0 flex-1 text-xs">
              <button
                type="button"
                disabled={!member.agent || !onOpenAgent}
                onPointerEnter={() => {
                  if (member.agent) warm(member.agent);
                }}
                onFocus={() => {
                  if (member.agent) warm(member.agent);
                }}
                onClick={() => {
                  if (!member.agent || !onOpenAgent) return;
                  setOpen(false);
                  onOpenAgent(member.agent);
                }}
                className="text-left break-words text-foreground outline-none enabled:hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                {member.title}
              </button>
              {member.startedAt && (
                <div className="mt-1">
                  <AgentElapsed
                    status={member.status ?? "running"}
                    startedAt={member.startedAt}
                    completedAt={member.completedAt}
                  />
                </div>
              )}
              {member.attention && <p className="mt-0.5 text-(--tot-waiting)">{member.label}</p>}
            </div>
            {control(member)}
          </li>
        ))}
      </ul>
    </PopoverContent>
  );
}

function BackgroundActivityWorkingCard({
  sectionState,
}: {
  sectionState: {
    working: ReturnType<typeof activityWorking>;
    name: string;
    run: ReturnType<typeof chatActivityRows>["run"];
    chat: import("@/lib/chat/session").ChatSessionState | null;
    animate: ReturnType<typeof usePreferences>["animate"];
    mood: ReturnType<typeof useCompanionMood>;
  };
}) {
  const { working, name, run, chat, animate, mood } = sectionState;
  return (
    <WorkingCard
      visible={working.tot}
      name={name}
      startedAt={
        run && chat?.projection?.messages.some((message) => message.id === run.userMessageId && message.notification)
          ? run.startedAt ?? run.requestedAt
          : workStartedAt(run, chat?.pending?.submittedAt)
      }
      label={`${name} is working`}
      attention={false}
      animate={animate}
      mood={mood}
    />
  );
}

function ActivityCardDetails({
  sectionState,
}: {
  sectionState: {
    pending: string | null;
    member: BackgroundActivityItem;
    act: (member: BackgroundActivityItem) => Promise<void>;
    inline: boolean;
  };
}) {
  const { pending, member, act, inline } = sectionState;
  if (!member.agent) return null;
  return (
    <button
      type="button"
      disabled={Boolean(pending) || !member.agent.runId}
      aria-busy={pending === member.id}
      aria-label={`${member.agent.resumable ? "Resume" : "Pause"} ${member.title}`}
      title={
        member.agent.resumable
          ? "Continue in the same thread with existing edits"
          : "Pause this run and keep its edits"
      }
      onPointerDown={preserveEditorFocus}
      onClick={() => void act(member)}
      className={cn(
        "flex w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
        inline ? "h-full" : "h-7",
      )}
    >
      {pending === member.id ? (
        <Spinner className="size-3" />
      ) : member.agent.resumable ? (
        <PlayIcon className="size-3" />
      ) : (
        <PauseIcon className="size-3" />
      )}
    </button>
  );
}

function ActivityCardDetails2({
  sectionState,
}: {
  sectionState: {
    row: Parameters<typeof ActivityCard>[0]["row"];
    mood: Parameters<typeof ActivityCard>[0]["mood"];
    awaiting: Parameters<typeof ActivityCard>[0]["awaiting"];
    name: Parameters<typeof ActivityCard>[0]["name"];
  };
}) {
  const { row, mood, awaiting, name } = sectionState;
  return (
    <span
      data-activity-icon
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        row.id.startsWith("coordinator:") ? "size-4" : "size-3.5",
      )}
    >
      {row.project ? (
        <ProjectFavicon project={row.project} className="size-3.5" />
      ) : row.id.startsWith("coordinator:") ? (
        <Companion
          className="size-4"
          mood={mood ?? (awaiting ? "waiting" : row.spinning ? "working" : "idle")}
          label={name}
        />
      ) : (
        <ProviderIcon
          driverKind={row.driver}
          label={providerLabel(row.driver)}
          className="size-3.5"
        />
      )}
    </span>
  );
}

function chatActivityRows({
  chat,
  session,
  agents,
  projects,
  agentsLive,
  name,
}: {
  chat: ReturnType<NonNullable<ReturnType<typeof useDirectChat>>["getState"]> | null;
  session: ReturnType<typeof useDirectChat>;
  agents: Parameters<typeof backgroundActivity>[0]["agents"];
  projects: Parameters<typeof backgroundActivity>[0]["projects"];
  agentsLive: boolean;
  name: string;
}) {
  const projection = chat?.projection;
  const run = foregroundChatRun(projection ?? null, true);
  const provider = projection?.providerThreads.find((item) => item.id === run?.providerThreadId);
  const latest =
    projection?.turnItems.findLast(
      (item) =>
        item.runId === run?.id && item.type === "error" && item.retry && item.status === "running",
    ) ??
    projection?.turnItems.findLast(
      (item) => item.runId === run?.id && !["user_message", "checkpoint"].includes(item.type),
    );
  const model = run?.modelSelection.model;
  const local = Boolean(chat && chatWorking(chat));
  const rows = backgroundActivity({
    children: projection?.subagents ?? [],
    agents,
    projects,
    chatEnvironmentId: session?.environmentId,
    latestRunId: projection?.runs.at(-1)?.id,
    chatStatus: chat?.status ?? "connecting",
    agentsLive,
    coordinator:
      !waitingForDelegation(run) && (run || local)
        ? {
            id: session!.thread.threadId,
            title: name,
            driver: typeof provider?.driver === "string" ? provider.driver : null,
            model: typeof model === "string" ? model : "",
            status: run?.status ?? "starting",
            request:
              projection?.messages.find((item) => item.id === run?.userMessageId)?.text ?? "",
            latest: latest
              ? {
                  type: latest.type,
                  status: typeof latest.status === "string" ? latest.status : undefined,
                  retry: latest.type === "error" ? latest.retry : undefined,
                }
              : undefined,
          }
        : undefined,
  });

  return { projection, run, local, rows };
}

function ActivityCardElapsedTime({
  sectionState,
}: {
  sectionState: {
    row: Parameters<typeof ActivityCard>[0]["row"];
    members: Parameters<typeof ActivityCard>[0]["members"];
    animate: Parameters<typeof ActivityCard>[0]["animate"];
  };
}) {
  const { row, members, animate } = sectionState;
  if (members.length !== 1) return null;
  const since = row.startedAt ? Date.parse(row.startedAt) : NaN;
  return (
    row.project &&
    (row.attention || row.spinning) &&
    (!row.attention && Number.isFinite(since) ? (
      <ElapsedTime since={since} />
    ) : (
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          row.attention ? "bg-(--tot-waiting)" : "bg-primary",
          !row.attention && animate && "animate-pulse motion-reduce:animate-none",
        )}
      />
    ))
  );
}
