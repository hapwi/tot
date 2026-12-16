// Compact status presentation follows T3's ProviderSubagentBar (MIT; vendor/t3/LICENSE).
// Tot keeps each independent task visible without exposing private child transcripts.
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { refreshPersonas, usePersonas, type PersonaSummary, type PersonaWorkerSummary } from "@/lib/act-as";
import { PersonaIcon } from "@/components/act-as";
import { MessageCircleIcon, PauseIcon, PlayIcon } from "@/components/icons";
import { useDirectChat, useSessionSelector } from "./chat-context";
import { shallowEqual } from "@/state/share";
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

/** Exact native threads in this chat's environment, keyed by thread id. */
function nativeThreads(agents: readonly Agent[], environmentId: string | undefined) {
  return new Map(
    agents
      .filter((agent) => Boolean(environmentId) && agent.environmentId === environmentId)
      .map((agent) => [agent.threadId, agent]),
  );
}

/** A grouped activity row is working unless every member waits on the user or is paused. */
const groupWorking = (members: BackgroundActivityItem[]) =>
  members.some((member) => !member.attention && !(member.agent && isPausedWorker(member.agent)));

function selectBackgroundActivityChat(
  state: import("@/lib/chat/session").ChatSessionState | null,
) {
  if (!state) return null;
  const projection = state.projection;
  const run = foregroundChatRun(projection ?? null, true);
  const local = chatWorking(state);
  const incoming = local
    ? (state.pending?.command.messageId ?? state.accepted?.messageId)
    : undefined;
  const provider = run
    ? projection?.providerThreads.find((item) => item.id === run.providerThreadId)
    : undefined;
  const latest = run
    ? (projection?.turnItems.findLast(
        (item) =>
          item.runId === run.id && item.type === "error" && item.retry && item.status === "running",
      ) ??
      projection?.turnItems.findLast(
        (item) => item.runId === run.id && !["user_message", "checkpoint"].includes(item.type),
      ))
    : undefined;
  const userMessage = run
    ? projection?.messages.find((item) => item.id === run.userMessageId)
    : undefined;
  return {
    status: state.status,
    personaSends: state.personaSends,
    pendingSubmittedAt: state.pending?.submittedAt,
    run,
    local,
    awaiting: chatNeedsInput(projection, incoming),
    subagents: projection?.subagents ?? null,
    latestRunId: projection?.runs.at(-1)?.id,
    driver: typeof provider?.driver === "string" ? provider.driver : null,
    requestText: userMessage?.text ?? "",
    runHasNotification: Boolean(userMessage?.notification),
    latestType: latest?.type,
    latestStatus: latest && typeof latest.status === "string" ? latest.status : undefined,
    latestRetryAttempt: latest?.type === "error" ? latest.retry?.attempt : undefined,
    latestRetryMax: latest?.type === "error" ? latest.retry?.maxAttempts : undefined,
  };
}

const sameNullableShallow = <T extends object>(a: T | null, b: T | null) =>
  a === b || (a !== null && b !== null && shallowEqual(a, b));

/** Subscriptions live here, so activity never ticks or re-renders the shell or editor. */
export function BackgroundActivity() {
  const store = useTotStore();
  const navigation = useContext(LocalNavigationContext);
  const session = useDirectChat();
  const chat = useSessionSelector(session, selectBackgroundActivityChat, sameNullableShallow);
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
      const section = personaDetails(persona, agents, projectAgents, environmentId);
      if (persona.projectBot)
        for (const root of personaThreads(persona)) groupedThreads.add(root.threadId);
      if (!section.active && !delivery.has(persona.id)) return [];
      for (const root of section.roots) groupedThreads.add(root.threadId);
      for (const id of section.workers.keys()) groupedThreads.add(id);
      return [{ persona, projectAgents, ...section }];
    });
    return { sections, groupedThreads, threads };
  }, [agents, delivery, environmentId, personas]);
  const sectionIds = new Set(sections.map(({ persona }) => persona.id));
  const run = chat?.run ?? null;
  const local = Boolean(chat?.local);
  const rows = backgroundActivity({
    children:
      chat?.subagents?.filter(
        (child) => !child.childThreadId || !groupedThreads.has(child.childThreadId),
      ) ?? [],
    agents:
      environmentId && groupedThreads.size
        ? agents.filter(
            (agent) => agent.environmentId !== environmentId || !groupedThreads.has(agent.threadId),
          )
        : agents,
    projects,
    chatEnvironmentId: session?.environmentId,
    latestRunId: chat?.latestRunId,
    chatStatus: chat?.status ?? "connecting",
    agentsLive,
    coordinator:
      !waitingForDelegation(run) && (run || local)
        ? {
            id: session!.thread.threadId,
            title: name,
            driver: chat?.driver ?? null,
            model: typeof run?.modelSelection.model === "string" ? run.modelSelection.model : "",
            status: run?.status ?? "starting",
            request: chat?.requestText ?? "",
            latest: chat?.latestType
              ? {
                  type: chat.latestType,
                  status: chat.latestStatus,
                  retry:
                    chat.latestRetryAttempt !== undefined
                      ? { attempt: chat.latestRetryAttempt, maxAttempts: chat.latestRetryMax }
                      : undefined,
                }
              : undefined,
          }
        : undefined,
  });
  // Tot's run is waiting on the user's approval or answer, not working.
  const awaiting = Boolean(chat?.awaiting);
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
  const staleConversation = chat?.status === "disconnected";
  const notice = (message: string) => (
    <p role="status" className="px-2 text-ui-xs text-muted-foreground">{message}</p>
  );
  const conversationNotice = staleConversation &&
    notice("Reconnecting to Tot. Showing the last reported conversation activity.");
  const workerNotice = agentsError &&
    notice("Could not refresh project activity. Showing the last reported activity.");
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
    run && chat?.runHasNotification
      ? (run.startedAt ?? run.requestedAt)
      : workStartedAt(run, chat?.pendingSubmittedAt);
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
            {conversationNotice}
            <div className="flex items-center justify-between gap-2 px-2 py-1 text-ui-xs">
              <span>{coordinator?.label ?? name}</span>
              {since && <AgentElapsed status="running" startedAt={since} />}
            </div>
          </>
        )}
      </WorkingCard>
      {sections.map((section) => {
        const { persona, ...work } = section;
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
        const extraWorking = Boolean(extra && groupWorking(extra.members));
        const request = work.roots.find((root) => root.attention)?.attention ??
          [...work.workers.values()].find((worker) => worker.attention)?.attention;
        const busy = work.roots.some((root) => root.working && !root.attention) ||
          [...work.workers.values()].some((worker) => !worker.attention && !worker.paused) ||
          extraWorking;
        const label = attentionLabel(request) ??
          (extra?.row.attention ? extra.row.label : null) ?? delivery.get(persona.id)?.label ??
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
              Boolean(request || extra?.row.attention)
            }
            animate={animate}
            mood={busy ? mood : "idle"}
          >
            {(close) => (
              <>
                {(work.workers.size > 0 || extra?.members.some((member) => member.agent)) && workerNotice}
                {(work.active || work.roots.some((root) => root.queued)) && (
                  <PersonaActivityDetails
                    {...work}
                    persona={persona}
                    environmentId={environmentId}
                    close={close}
                    onAgentAction={onAgentAction}
                    threads={threads}
                  />
                )}
                {extra && details(extra.members, close)}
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
                {members.some((member) => member.agent) && workerNotice}
                {members.some((member) => !member.agent) && conversationNotice}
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
  const activeWorkers = personaActivityWorkers(persona.workers);
  const children =
    projectAgents?.filter(
      (agent) =>
        !rootIds.has(agent.threadId) &&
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
      attention: agent.attention ?? undefined,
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

function PersonaActivityDetails({
  persona,
  roots,
  workers,
  projectAgents,
  environmentId,
  close,
  onAgentAction,
  threads,
}: ReturnType<typeof personaDetails> & {
  persona: PersonaSummary;
  projectAgents?: Agent[];
  environmentId?: string;
  close: () => void;
  onAgentAction: (agent: Agent) => Promise<void>;
  threads?: ReadonlyMap<string, Agent>;
}) {
  const navigation = useContext(LocalNavigationContext);
  const { pending, error, act } = useActivityAction(onAgentAction);
  const listed = [...workers.values()];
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
