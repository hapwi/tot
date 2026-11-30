// Compact status presentation follows T3's ProviderSubagentBar (MIT; vendor/t3/LICENSE).
// Tot keeps each independent task visible without exposing private child transcripts.
import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { refreshPersonas, usePersonas, type PersonaSummary, type PersonaWorkerSummary } from "@/lib/act-as";
import { PersonaIcon } from "@/components/act-as";
import { MessageCircleIcon, PauseIcon, PlayIcon } from "@/components/icons";
import { useDirectChat } from "./chat-context";
import { useAgentList, useAgentsError, useDiscoveryProjects } from "@/state/selectors";
import { useWarmThread } from "@/hooks/use-native-thread";
import { ProviderIcon } from "@/components/provider-icon";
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
  isPausedWorker,
  personaThreadAgents,
  projectBotActivityAgents,
  projectBotDeliveryActivity,
  waitingForDelegation,
  type BackgroundActivityItem,
} from "@/lib/chat/background-activity";
import {
  workspaceSummary,
  workspaceThreads,
  type WorkspaceGroup,
} from "@/lib/chat/workspace-activity";
import { cn } from "@/lib/utils";
import { useCompanionMood } from "@/hooks/use-companion-mood";
import { chatNeedsInput } from "../../../../src/chat/request-state";
import { chatWorking, foregroundChatRun } from "@/lib/chat/session";
import { WorkingCard } from "./working-indicator";
import { workStartedAt } from "@/lib/chat/work-started";
import { personaThreadAgent } from "@/lib/native-thread-agent";
import {
  personaActivityPill,
  personaActivityThreads,
  personaActivityWorkers,
  personaThreads,
  personaWorkerActive,
} from "@/lib/persona-presentation";
import {
  ProjectEntryPoints,
  ProjectWorkspaceDetails,
  nativeThreads,
  projectWorkspaceGroups,
} from "./project-workspace-activity";

const subscribeNothing = () => () => {};
const noChat = () => null;

/** A grouped activity row is working unless every member waits on the user or is paused. */
const groupWorking = (members: BackgroundActivityItem[]) =>
  members.some((member) => !member.attention && !(member.agent && isPausedWorker(member.agent)));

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
  const personas = usePersonas();
  const sends = chat?.personaSends;
  const delivery = useMemo(() => projectBotDeliveryActivity(sends ?? [], personas), [sends, personas]);
  useEffect(() => {
    const received = new Set(sends?.flatMap((item) =>
      item.phase === "accepted" && item.awaitingActivity ? [item.command.messageId] : [],
    ));
    if (!session || !received.size) return;
    let current = true;
    void refreshPersonas().then(() => {
      if (current) session.personas.activityRefreshed(received);
    });
    return () => { current = false; };
  }, [session, sends]);
  const environmentId = session?.environmentId;
  const agentsLive = !agentsError;
  const { sections, groupedThreads, threads } = useMemo(() => {
    const groupedThreads = new Set<string>();
    const threads = nativeThreads(agents, environmentId);
    const sections = personas.flatMap((persona) => {
      const projectAgents =
        persona.projectBot && environmentId
          ? projectBotActivityAgents(persona, agents, environmentId)
          : undefined;
      // A project's workspaces count only while their owner or contributors genuinely run, wait
      // on the user, or wait for review; an idle board or an available preview is not activity.
      const groups = persona.projectBot
        ? projectWorkspaceGroups(persona, threads, agentsLive)
        : [];
      const managed = new Set((persona.teams ?? []).flatMap((team) => [
        team.owner,
        ...team.assignments.flatMap((task) =>
          task.threadId && task.status !== "integrated" && task.status !== "withdrawn" ? [task.threadId] : [],
        ),
      ]));
      for (const id of managed) groupedThreads.add(id);
      const section = personaDetails(persona, agents, projectAgents, environmentId, managed);
      const summary = workspaceSummary(groups);
      if (persona.projectBot)
        for (const root of personaThreads(persona)) groupedThreads.add(root.threadId);
      if (!section.active && !summary && !delivery.has(persona.id)) return [];
      for (const root of section.roots) groupedThreads.add(root.threadId);
      for (const id of section.workers.keys()) groupedThreads.add(id);
      for (const id of workspaceThreads(groups)) groupedThreads.add(id);
      return [{ persona, projectAgents, groups, summary, ...section }];
    });
    return { sections, groupedThreads, threads };
  }, [agents, agentsLive, delivery, environmentId, personas]);
  const sectionIds = new Set(sections.map(({ persona }) => persona.id));
  const { projection, run, local, rows } = chatActivityRows({
    chat,
    session,
    groupedThreads,
    agents:
      environmentId && groupedThreads.size
        ? agents.filter(
            (agent) => agent.environmentId !== environmentId || !groupedThreads.has(agent.threadId),
          )
        : agents,
    projects,
    agentsLive,
    name,
  });
  // Tot's run is waiting on the user's approval or answer, not working.
  const incoming = local
    ? (chat?.pending?.command.messageId ?? chat?.accepted?.messageId)
    : undefined;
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
  const onAgentAction = async (agent: Agent) => {
    if (!agent.runId) return;
    if (agent.resumable) {
      await store.resumeAgent(agent);
      return;
    }
    await confirmedStop("/api/agent/stop", {
      threadId: agent.threadId,
      runId: agent.runId,
      ...(agent.environmentId ? { environmentId: agent.environmentId } : {}),
    });
    await Promise.all([store.loadAgents(), store.refresh()]);
  };
  const groups = new Map(
    groupBackgroundActivity(rows.filter((row) => !row.id.startsWith("coordinator:"))).map(
      (group) => [group.id, group],
    ),
  );
  const stale = (chat?.status === "disconnected" || agentsError) && (
    <p role="status" className="px-2 text-ui-xs text-muted-foreground">
      Connection lost. Showing the last reported activity.
    </p>
  );
  const details = (members: BackgroundActivityItem[], close: () => void) => (
    <BackgroundActivityCards
      rows={members}
      onAgentAction={onAgentAction}
      onOpenAgent={(agent) => {
        close();
        navigation?.thread(agent.threadId, agent.environmentId ?? undefined, agent);
      }}
    />
  );
  const since =
    run &&
    projection?.messages.some((message) => message.id === run.userMessageId && message.notification)
      ? (run.startedAt ?? run.requestedAt)
      : workStartedAt(run, chat?.pending?.submittedAt);
  return (
    <>
      <WorkingCard
        visible={foregroundWorking}
        name={name}
        label={`${name} is working`}
        attention={false}
        animate={animate}
        mood={mood}
      >
        {() => (
          <>
            {stale}
            <div className="flex items-center justify-between gap-2 px-2 py-1 text-ui-xs">
              <span>{coordinator?.label ?? name}</span>
              {since && <AgentElapsed status="running" startedAt={since} />}
            </div>
          </>
        )}
      </WorkingCard>
      {sections.map((section) => {
        const { persona, groups: workspaces, summary, ...work } = section;
        const isProject = persona.projectBot && persona.projectId;
        const key = isProject
          ? `project:${JSON.stringify([environmentId ?? null, persona.projectId])}`
          : persona.id;
        const extra = groups.get(key);
        groups.delete(key);
        const owner =
          persona.projectBot && persona.name.toLowerCase() === name.toLowerCase()
            ? `${persona.name} project`
            : persona.name;
        // A project whose bot rests keeps its card only for live workspace work; the label and
        // mood then describe that work instead of claiming the bot is working.
        const extraWorking = Boolean(extra && groupWorking(extra.members));
        const request = work.roots.find((root) => root.attention)?.attention ??
          [...work.workers.values()].find((worker) => worker.attention)?.attention;
        const busy = work.roots.some((root) => root.working && !root.attention) ||
          [...work.workers.values()].some((worker) => !worker.attention && !worker.paused) ||
          extraWorking || Boolean(summary?.working);
        const label = delivery.get(persona.id)?.label ??
          attentionLabel(request) ?? (summary?.attention ? summary.label : null) ??
          (extra?.row.attention ? extra.row.label : null) ?? summary?.label ??
          (busy ? `${persona.name} is working` : work.waiting ? "Waiting for worker results" :
            [...work.workers.values()].some((worker) => worker.paused) ? "Worker paused" : extra?.row.label ?? "Working");
        return (
          <WorkingCard
            key={persona.id}
            visible
            name={owner}
            label={label}
            avatar={<PersonaIcon persona={persona} className="size-4 shrink-0 rounded-sm" />}
            attention={
              Boolean(request || summary?.attention || extra?.row.attention)
            }
            animate={animate}
            mood={busy ? mood : "idle"}
          >
            {(close) => (
              <>
                {stale}
                {(work.active || workspaces.length > 0 || work.roots.some((root) => root.queued)) && (
                  <PersonaActivityDetails
                    {...work}
                    persona={persona}
                    environmentId={environmentId}
                    close={close}
                    onAgentAction={onAgentAction}
                    workspaces={workspaces}
                    threads={threads}
                  />
                )}
                {extra && details(extra.members, close)}
                {isProject && (
                  <ProjectEntryPoints
                    persona={persona}
                    close={close}
                    preview={Boolean(
                      persona.hasWorkspacePreview || workspaces.some((group) => group.preview),
                    )}
                  />
                )}
              </>
            )}
          </WorkingCard>
        );
      })}
      {[...delivery].filter(([id]) => !sectionIds.has(id)).map(([id, receipt]) => (
        <WorkingCard
          key={id}
          visible
          {...receipt}
          avatar={<MessageCircleIcon aria-hidden className="size-4" />}
          attention={false}
          animate={animate}
          mood="idle"
        />
      ))}
      {[...groups.values()].map(({ id, row, members }) => {
        const project = row.project;
        const title = project?.title ?? row.title;
        const owner =
          project && title.toLowerCase() === name.toLowerCase() ? `${title} project` : title;
        const label = project && groupWorking(members) ? `${title} is working` : row.label;
        return (
          <WorkingCard
            key={id}
            visible
            name={owner}
            label={label}
            avatar={
              project ? (
                <ProjectFavicon project={project} className="size-4" />
              ) : (
                <MessageCircleIcon aria-hidden className="size-4" />
              )
            }
            attention={row.attention}
            animate={animate}
            mood={mood}
          >
            {(close) => (
              <>
                {stale}
                {details(members, close)}
              </>
            )}
          </WorkingCard>
        );
      })}
    </>
  );
}

const personaThreadRow =
  "flex min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

const attentionLabel = (attention: Agent["attention"]) =>
  attention === "approval"
    ? "Needs your approval"
    : attention === "question"
      ? "Needs your answer"
      : null;

function personaDetails(
  persona: PersonaSummary,
  agents: Agent[],
  projectAgents?: Agent[],
  environmentId?: string,
  managed: ReadonlySet<string> = new Set(),
) {
  const roots = persona.projectBot
    ? personaThreads(persona).map((root) => {
        const live = projectAgents?.find((agent) => agent.threadId === root.threadId);
        return {
          ...root,
          attention: live?.attention ?? root.attention,
        };
      })
    : personaActivityThreads(persona);
  const rootIds = new Set(roots.map((root) => root.threadId));
  const activeWorkers = personaActivityWorkers(persona.workers).filter((worker) => !managed.has(worker.threadId));
  const children =
    projectAgents?.filter(
      (agent) =>
        !managed.has(agent.threadId) && !rootIds.has(agent.threadId) &&
        (personaWorkerActive(agent.status) || agent.attention || isPausedWorker(agent)),
    ) ??
    (environmentId
      ? [
          ...new Map(
            roots
              .flatMap((root) => personaThreadAgents(agents, root.threadId, environmentId))
              .map((agent) => [agent.threadId, agent]),
          ).values(),
        ]
      : []);
  const workers = new Map<
    string,
    PersonaWorkerSummary & { attention?: Agent["attention"]; agent?: Agent; paused?: boolean }
  >(activeWorkers.map((worker) => [worker.threadId, worker]));
  for (const agent of children)
    workers.set(agent.threadId, {
      threadId: agent.threadId,
      title: agent.title,
      status: agent.status,
      runId: agent.runId ?? workers.get(agent.threadId)?.runId,
      startedAt: agent.startedAt ?? workers.get(agent.threadId)?.startedAt,
      driverKind: agent.driverKind ?? workers.get(agent.threadId)?.driverKind,
      attention: agent.attention,
      agent,
      paused: isPausedWorker(agent),
    });
  const currentRoots = roots.filter(
    (root) => root.working || root.queued || root.waitingForWorkers || root.attention,
  );
  return {
    roots: currentRoots.length ? currentRoots : roots.slice(0, 1),
    workers,
    ...personaActivityPill(roots, [...workers.values()], persona.projectBot),
  };
}

/** Workspace rows whose native run can still be paused or resumed from the card. */
const controllable = new Set(["working", "waiting", "queued", "attention", "paused"]);

function PersonaActivityDetails({
  persona,
  roots,
  workers,
  projectAgents,
  environmentId,
  close,
  onAgentAction,
  workspaces = [],
  threads,
}: ReturnType<typeof personaDetails> & {
  persona: PersonaSummary;
  projectAgents?: Agent[];
  environmentId?: string;
  close: () => void;
  onAgentAction: (agent: Agent) => Promise<void>;
  /** Named workspaces; their owner and contributors appear only beneath their heading. */
  workspaces?: WorkspaceGroup[];
  threads?: ReadonlyMap<string, Agent>;
}) {
  const navigation = useContext(LocalNavigationContext);
  const { pending, error, act } = useActivityAction(onAgentAction);
  const claimed = workspaceThreads(workspaces);
  const listed = [...workers.values()].filter((worker) => !claimed.has(worker.threadId));
  const agentFor = (threadId: string) =>
    projectAgents?.find((agent) => agent.threadId === threadId) ??
    workers.get(threadId)?.agent ??
    threads?.get(threadId);
  const visit = (threadId: string) => {
    close();
    const worker = workers.get(threadId);
    const fallback = environmentId
      ? personaThreadAgent(
          { ...persona, ...roots.find((root) => root.threadId === threadId), threadId },
          environmentId,
        )
      : undefined;
    const agent =
      agentFor(threadId) ??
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
  const projectId = persona.projectId;
  return (
    <section aria-label={persona.name} className="flex flex-col gap-1">
      {roots.map((root) => (
        <button
          key={root.threadId}
          type="button"
          disabled={!navigation || !environmentId}
          onClick={() => visit(root.threadId)}
          className={cn(
            personaThreadRow,
            persona.projectBot &&
              "bg-foreground/7 shadow-sm ring-1 ring-inset ring-foreground/12 hover:bg-foreground/16 focus-visible:bg-foreground/16",
          )}
        >
          <PersonaIcon persona={persona} className="size-6 shrink-0 rounded-md" />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-2">
              <span
                className="min-w-0 flex-1 truncate text-ui font-medium"
                title={root.title || persona.name}
              >
                {persona.projectBot ? persona.name : root.title || persona.name}
              </span>
              {persona.projectBot && (
                <span className="shrink-0 text-ui-xs text-muted-foreground">Project bot</span>
              )}
            </span>
            <span
              className={cn(
                "flex items-baseline gap-2 text-ui-xs",
                root.attention ? "text-(--tot-waiting)" : "text-muted-foreground",
              )}
            >
              {attentionLabel(root.attention) ??
                (root.waitingForWorkers
                  ? "Waiting for worker results"
                  : root.working
                    ? "Working"
                    : root.queued ? "Queued" : "Ready")}
              {root.working && !root.attention && root.startedAt && (
                <AgentElapsed status="running" startedAt={root.startedAt} />
              )}
            </span>
          </span>
        </button>
      ))}
      {workspaces.length > 0 && (
        <ProjectWorkspaceDetails
          groups={workspaces}
          agentFor={agentFor}
          disabled={!navigation || !environmentId}
          rowClassName={personaThreadRow}
          onOpen={visit}
          onOpenPreview={
            navigation?.workspacePreview && projectId
              ? () => {
                  close();
                  navigation.workspacePreview!(projectId);
                }
              : undefined
          }
          action={(row, agent) =>
            agent?.ownedByTot &&
            agent.runId && (!row.runId || row.runId === agent.runId) &&
            controllable.has(row.tone) && (
              <ActivityCardDetails agent={agent} title={row.title} pending={pending} act={act} />
            )
          }
        />
      )}
      {persona.projectBot && listed.length > 0 && (
        <span className="px-2 pt-1.5 text-ui-xs font-medium text-muted-foreground">
          {listed.length === 1 ? "Worker" : `${listed.length} workers`}
        </span>
      )}
      {listed.map((worker) => {
        const driver = worker.driverKind;
        const agent = worker.agent;
        const attention = attentionLabel(worker.attention);
        const status = worker.paused
          ? "Paused"
          : worker.status === "running"
            ? "Working"
            : worker.status.replace(/^./, (character) => character.toUpperCase());
        return (
          <div key={worker.threadId} className="flex min-w-0 items-center">
            <button
              type="button"
              disabled={!navigation || !environmentId}
              onClick={() => visit(worker.threadId)}
              className={cn(personaThreadRow, "flex-1")}
            >
              <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
                {driver ? (
                  <ProviderIcon driverKind={driver} label={providerLabel(driver)} />
                ) : (
                  <MessageCircleIcon aria-hidden className="size-4" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui" title={worker.title}>
                  {worker.title}
                </span>
                <span
                  className={cn(
                    "flex items-baseline gap-2 text-ui-xs",
                    attention ? "text-(--tot-waiting)" : "text-muted-foreground",
                  )}
                >
                  {[attention ?? status, agent?.model, agent?.reasoning?.effort]
                    .filter(Boolean)
                    .join(" · ")}
                  {!attention && worker.status === "running" && worker.startedAt && (
                    <AgentElapsed status={worker.status} startedAt={worker.startedAt} />
                  )}
                </span>
              </span>
            </button>
            {persona.projectBot && agent?.ownedByTot && (
              <ActivityCardDetails agent={agent} title={worker.title} pending={pending} act={act} />
            )}
          </div>
        );
      })}
      {error && (
        <p role="alert" className="px-2 text-ui-xs text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}

type AgentActions = {
  onAgentAction?: (agent: Agent) => Promise<void>;
  onOpenAgent?: (agent: Agent) => void;
};

function useActivityAction(onAgentAction: AgentActions["onAgentAction"]) {
  const [pending, setPending] = useState<Agent | null>(null);
  const pendingRef = useRef(false);
  const [error, setError] = useState("");
  return {
    pending,
    error,
    act: async (agent: Agent) => {
      if (!onAgentAction || pendingRef.current) return;
      pendingRef.current = true;
      setPending(agent);
      setError("");
      try {
        await onAgentAction(agent);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not update this worker.");
      } finally {
        pendingRef.current = false;
        setPending(null);
      }
    },
  };
}

export function BackgroundActivityCards({
  rows,
  onAgentAction,
  onOpenAgent,
}: {
  rows: BackgroundActivityItem[];
} & AgentActions) {
  const { pending, error, act } = useActivityAction(onAgentAction);
  const warm = useWarmThread();
  return (
    <>
      {groupBackgroundActivity(rows).map(({ id, row, members }) => (
        <section key={id} className="px-2 text-ui-xs">
          {row.project && <h3 className="py-1 font-medium">{row.project.title}</h3>}
          {members.map((member) => (
            <div key={member.id} className="flex items-center gap-2 py-1">
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  disabled={!member.agent || !onOpenAgent}
                  onFocus={() => member.agent && warm(member.agent)}
                  onPointerEnter={() => member.agent && warm(member.agent)}
                  onClick={() => member.agent && onOpenAgent?.(member.agent)}
                  className="text-left break-words enabled:hover:underline"
                >
                  {member.title}
                </button>
                <div className="flex flex-wrap gap-x-2 text-muted-foreground">
                  <span>
                    {[
                      member.attention || (member.agent && isPausedWorker(member.agent))
                        ? member.label
                        : (member.detail ?? member.status),
                      member.model,
                      member.agent?.reasoning?.effort,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {member.startedAt && (
                    <AgentElapsed
                      status={member.status ?? "running"}
                      startedAt={member.startedAt}
                      completedAt={member.completedAt}
                    />
                  )}
                </div>
              </div>
              {member.agent && onAgentAction && (
                <ActivityCardDetails
                  agent={member.agent}
                  title={member.title}
                  pending={pending}
                  act={act}
                />
              )}
            </div>
          ))}
        </section>
      ))}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  );
}

function ActivityCardDetails({
  agent,
  title,
  pending,
  act,
  inline,
}: {
  agent: Agent;
  title: string;
  pending: Agent | null;
  act: (agent: Agent) => Promise<void>;
  inline?: boolean;
}) {
  const busy =
    pending?.threadId === agent.threadId && pending?.environmentId === agent.environmentId;
  return (
    <button
      type="button"
      disabled={Boolean(pending) || !agent.runId}
      aria-busy={busy}
      aria-label={`${agent.resumable ? "Resume" : "Pause"} ${title}`}
      title={
        agent.resumable
          ? "Continue in the same thread with existing edits"
          : "Pause this run and keep its edits"
      }
      onPointerDown={preserveEditorFocus}
      onClick={() => void act(agent)}
      className={cn(
        "flex w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
        inline ? "h-full" : "h-7",
      )}
    >
      {busy ? (
        <Spinner className="size-3" />
      ) : agent.resumable ? (
        <PlayIcon className="size-3" />
      ) : (
        <PauseIcon className="size-3" />
      )}
    </button>
  );
}

function chatActivityRows({
  chat,
  session,
  agents,
  projects,
  agentsLive,
  groupedThreads,
  name,
}: {
  chat: ReturnType<NonNullable<ReturnType<typeof useDirectChat>>["getState"]> | null;
  session: ReturnType<typeof useDirectChat>;
  agents: Parameters<typeof backgroundActivity>[0]["agents"];
  projects: Parameters<typeof backgroundActivity>[0]["projects"];
  agentsLive: boolean;
  groupedThreads: ReadonlySet<string>;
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
    children:
      projection?.subagents.filter(
        (child) => !child.childThreadId || !groupedThreads.has(child.childThreadId),
      ) ?? [],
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
