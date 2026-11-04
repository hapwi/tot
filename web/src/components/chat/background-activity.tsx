// Compact status presentation follows T3's ProviderSubagentBar (MIT; vendor/t3/LICENSE).
// Tot keeps each independent task visible without exposing private child transcripts.
import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePersonas } from "@/lib/act-as";
import { PersonaIcon } from "@/components/act-as";
import { PauseIcon, PlayIcon } from "@/components/icons";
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
  groupBackgroundActivity,
  projectWorkActivity,
  type BackgroundActivityItem,
} from "@/lib/chat/background-activity";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { ActivityPresentation } from "@/lib/chat/activity-presentation";
import { useCompanionMood } from "@/hooks/use-companion-mood";
import type { CompanionMood } from "@/lib/companion-mood";
import { chatNeedsInput } from "../../../../src/chat/request-state";
import { chatWorking } from "@/lib/chat/session";
import { useWorkSummary, StateMark } from "@/components/work-summary";
import { useNow } from "@/state/clock";
import { taskListStatus } from "@/lib/task-presentation";
import { WorkingCard } from "./working-indicator";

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
  const tasks = useWorkSummary();
  const now = useNow(15_000);
  const projects = useDiscoveryProjects();
  const agentsError = useAgentsError();
  const { animate, prefs } = usePreferences();
  const projection = chat?.projection;
  const run = projection?.runs.findLast((item) =>
    ["queued", "preparing", "starting", "running", "waiting"].includes(item.status),
  );
  const provider = projection?.providerThreads.find((item) => item.id === run?.providerThreadId);
  const latest = projection?.turnItems.findLast(item => item.runId === run?.id &&
    !["user_message", "checkpoint"].includes(item.type));
  const model = run?.modelSelection.model;
  const local = Boolean(chat && chatWorking(chat));
  const mood = useCompanionMood(Boolean(run) || local);
  const name = prefs.nickname.trim() || "Tot";
  const rows = backgroundActivity({
    children: projection?.subagents ?? [],
    agents,
    projects,
    chatEnvironmentId: session?.environmentId,
    latestRunId: projection?.runs.at(-1)?.id,
    chatLive: chat?.status === "live",
    agentsLive: !agentsError,
    coordinator:
      run || local
        ? {
            id: session!.thread.threadId,
            title: name,
            driver: typeof provider?.driver === "string" ? provider.driver : null,
            model: typeof model === "string" ? model : "",
            status: run?.status ?? "starting",
            request:
              projection?.messages.find((item) => item.id === run?.userMessageId)?.text ?? "",
            latest: latest ? { type: latest.type,
              status: typeof latest.status === "string" ? latest.status : undefined } : undefined,
          }
        : undefined,
  });
  // Tot's run is waiting on the user's approval or answer, not working.
  const incoming = local
    ? (chat?.pending?.command.messageId ?? chat?.accepted?.messageId)
    : undefined;
  const personas = usePersonas();
  const awaiting = chatNeedsInput(projection, incoming);
  const coordinator = rows.find((row) => row.id.startsWith("coordinator:"));
  if (coordinator && local && !run) Object.assign(coordinator, { label: `${name} is working` });
  // One steady card while Tot is busy with any of the user's messages. It leaves once Tot's
  // answer is the newest item and nothing else is sending or queued, so back-to-back messages
  // do not make it disappear and reappear for each one. Gates have their own controls.
  const newest = projection?.turnItems.findLast((item) => item.type !== "checkpoint");
  const waiting =
    Boolean(chat?.pending) ||
    Boolean(chat?.optimistic.length) ||
    Boolean(projection?.runs.some((item) => item.status === "queued"));
  const answered = newest?.type === "assistant_message" && !waiting;
  const working = Boolean(coordinator && (run || local) && !awaiting && !answered);
  return (
    <>
      {/* Tot's own card always comes first, ahead of project work. */}
      <WorkingCard
        visible={working}
        name={name}
        label={coordinator?.label ?? `${name} is working`}
        attention={coordinator?.attention ?? false}
        animate={animate}
        mood={mood}
      />
      {personas.map((persona) => (
        <WorkingCard
          key={`act-as:${persona.id}`}
          visible={Boolean(persona.working)}
          startedAt={persona.startedAt}
          name={persona.name}
          label={`${persona.name} is working`}
          attention={false}
          animate={animate}
          mood={mood}
          avatar={<PersonaIcon persona={persona} className="ml-0.5 size-5 rounded-md" />}
        />
      ))}
      <BackgroundActivityCards
      rows={projectWorkActivity(rows.filter((row) => !row.id.startsWith("coordinator:")), tasks, projects, now)}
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
  latest.current = rows;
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
  const navigation = useContext(LocalNavigationContext);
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
    onAgentAction && (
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
  return (
    <li className="flex shrink-0 list-none flex-col items-start gap-1">
      <div className="inline-flex h-7 min-w-0 items-center tot-card rounded-lg">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={!row.project && !row.agent && !row.task}
              className="tot-activity-card relative inline-flex h-full min-w-0 max-w-[min(22rem,calc(100vw-12rem))] shrink-0 items-center gap-1.5 rounded-lg px-2 text-ui-xs transition-colors enabled:hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none!"
              data-motion={animate ? "on" : "off"}
              title={members
                .map((member) =>
                  [member.title, member.model, member.detail].filter(Boolean).join("\n"),
                )
                .join("\n\n")}
            >
              <span
                data-activity-icon
                className={cn(
                  "inline-flex shrink-0 items-center justify-center",
                  row.id.startsWith("coordinator:") ? "size-6" : "size-3.5",
                )}
              >
                {row.project ? (
                  <ProjectFavicon project={row.project} className="size-3.5" />
                ) : row.id.startsWith("coordinator:") ? (
                  <Companion
                    className="size-6"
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
              <span
                role="status"
                aria-label={`${name}, ${row.project?.title ?? row.title}: ${row.label}${members.length > 1 ? `, ${members.length} activities` : ""}`}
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
              {row.project &&
                (row.attention || members.some((member) => member.spinning)) &&
                (!row.attention && workingSince(members) ? (
                  <ElapsedTime since={workingSince(members)!} />
                ) : (
                  <span
                    aria-hidden
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      row.attention ? "bg-(--tot-waiting)" : "bg-primary",
                      !row.attention && animate && "animate-pulse motion-reduce:animate-none",
                    )}
                  />
                ))}
            </button>
          </PopoverTrigger>
          {(row.project || row.agent || row.task) && (
            <PopoverContent
              side="top"
              align="start"
              className="w-80 max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0"
              aria-label={`${row.project?.title ?? "Workspace"} activity`}
            >
              <div className="flex h-9 items-center gap-1.5 border-b border-border px-3">
                <span className="min-w-0 truncate text-sm font-medium">
                  {row.project?.title ?? "Workspace"}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {members.length === 1 ? "1 activity" : `${members.length} activities`}
                </span>
              </div>
              <ul className="flex max-h-64 flex-col gap-px overflow-y-auto p-1">
                {members.map((member) => (
                  <li
                    key={member.id}
                    className="flex items-center gap-2.5 rounded-md py-1.5 pr-1 pl-2 transition-colors hover:bg-accent"
                  >
                    {member.task && !member.agent ? (
                      <StateMark state={taskListStatus(member.task).state} className="mt-0.5 size-3.5" />
                    ) : (
                      <ProviderIcon
                        driverKind={member.driver}
                        label={providerLabel(member.driver)}
                        className="mt-0.5 size-3.5 shrink-0"
                      />
                    )}
                    <div className="min-w-0 flex-1 text-xs">
                      <button
                        type="button"
                        disabled={member.agent ? !onOpenAgent : !member.task || !navigation}
                        onPointerEnter={() => { if (member.agent) warm(member.agent); }}
                        onFocus={() => { if (member.agent) warm(member.agent); }}
                        onClick={() => {
                          setOpen(false);
                          if (member.agent) onOpenAgent?.(member.agent);
                          else if (member.task) navigation?.work(member.task.id);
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
                      {member.task && (
                        <button
                          type="button"
                          onClick={() => { setOpen(false); navigation?.work(member.task!.id); }}
                          disabled={!navigation}
                          aria-label={`Work details for ${member.task.title}, ${taskListStatus(member.task).label}`}
                          className="mt-1 flex min-h-7 items-center gap-1.5 rounded-sm text-left text-muted-foreground outline-none enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <StateMark state={taskListStatus(member.task).state} />
                          {taskListStatus(member.task).label} · Work details
                        </button>
                      )}
                      {member.detail && <p className="mt-0.5 break-words text-muted-foreground">{member.detail}</p>}
                      {member.attention && (
                        <p className="mt-0.5 text-(--tot-waiting)">{member.label}</p>
                      )}
                    </div>
                    {control(member)}
                  </li>
                ))}
              </ul>
            </PopoverContent>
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

/** When the earliest still-running thread in a pill started, so a group times its whole run. */
function workingSince(members: BackgroundActivityItem[]) {
  const starts = members
    .filter((member) => member.spinning && member.startedAt)
    .map((member) => Date.parse(member.startedAt!))
    .filter(Number.isFinite);
  return starts.length ? Math.min(...starts) : null;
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
