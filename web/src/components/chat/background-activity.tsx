// Compact status presentation follows T3's ProviderSubagentBar (MIT; vendor/t3/LICENSE).
// Tot keeps each independent task visible without exposing private child transcripts.
import { type ReactNode, useContext, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePersonas, type PersonaSummary, type PersonaWorkerSummary } from "@/lib/act-as";
import { PersonaIcon } from "@/components/act-as";
import {
  ChevronRightIcon,
  LayersIcon,
  MessageCircleIcon,
  PauseIcon,
  PlayIcon,
} from "@/components/icons";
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

const teamStatus: Record<string, string> = {
  assigned: "Assigned",
  editing: "In progress",
  ready: "Ready for review",
  applying: "Integrating",
  integrated: "Integrated",
  withdrawn: "Withdrawn",
};

const subscribeNothing = () => () => {};
const noChat = () => null;
const threadKey = (agent: Agent) => JSON.stringify([agent.environmentId, agent.threadId]);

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
  const environmentId = session?.environmentId;
  const { projectAgents, groupedAgents } = useMemo(() => {
    const projectAgents = new Map<string, Agent[]>();
    const groupedAgents = new Set<string>();
    if (environmentId && navigation) {
      for (const persona of personas) {
        if (!persona.projectBot) continue;
        const members = projectBotActivityAgents(persona, agents, environmentId);
        projectAgents.set(persona.id, members);
        for (const member of members) groupedAgents.add(threadKey(member));
      }
    }
    return { projectAgents, groupedAgents };
  }, [agents, environmentId, navigation, personas]);
  const { projection, run, local, rows } = chatActivityRows({
    chat,
    session,
    agents: groupedAgents.size
      ? agents.filter((agent) => !groupedAgents.has(threadKey(agent)))
      : agents,
    projects,
    agentsLive: !agentsError,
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
  const sections = useMemo(
    () =>
      personas
        .map((persona) => ({
          persona,
          ...personaDetails(persona, agents, projectAgents.get(persona.id), environmentId),
        }))
        .filter((section) => section.active),
    [personas, agents, projectAgents, environmentId],
  );
  const background = rows.filter((row) => !row.id.startsWith("coordinator:"));
  const owner = activityOwner(
    foregroundWorking,
    name,
    sections.map(({ persona }) => persona),
    background,
    environmentId,
  );

  const since =
    run &&
    projection?.messages.some((message) => message.id === run.userMessageId && message.notification)
      ? (run.startedAt ?? run.requestedAt)
      : workStartedAt(run, chat?.pending?.submittedAt);
  return (
    <WorkingCard
      visible={foregroundWorking || sections.length > 0 || background.length > 0}
      name={owner.name}
      label={
        !foregroundWorking &&
        !background.length &&
        sections.length > 0 &&
        sections.every((s) => !s.running)
          ? "Project workspaces"
          : owner.label
      }
      avatar={owner.avatar}
      attention={false}
      animate={animate}
      mood={mood}
    >
      {(close) => (
        <>
          {(chat?.status === "disconnected" || agentsError) && (
            <p role="status" className="px-2 text-ui-xs text-muted-foreground">
              Connection lost. Showing the last reported activity.
            </p>
          )}
          {foregroundWorking && (
            <div className="flex items-center justify-between gap-2 px-2 py-1 text-ui-xs">
              <span>{coordinator?.label ?? `${name} is working`}</span>
              {since && <AgentElapsed status="running" startedAt={since} />}
            </div>
          )}
          {sections.map((section) => (
            <PersonaActivityDetails
              key={section.persona.id}
              {...section}
              projectAgents={projectAgents.get(section.persona.id)}
              environmentId={environmentId}
              close={close}
              onAgentAction={onAgentAction}
            />
          ))}
          {background.length > 0 && (
            <BackgroundActivityCards
              rows={background}
              onAgentAction={onAgentAction}
              onOpenAgent={(agent) => {
                close();
                navigation?.thread(agent.threadId, agent.environmentId ?? undefined, agent);
              }}
            />
          )}
          {!foregroundWorking && !sections.length && !background.length && (
            <p className="p-2 text-ui-xs">No active work</p>
          )}
        </>
      )}
    </WorkingCard>
  );
}

function activityOwner(
  foreground: boolean,
  nickname: string,
  personas: PersonaSummary[],
  background: BackgroundActivityItem[],
  environmentId?: string,
) {
  if (foreground) return { name: nickname, label: `${nickname} is working` };

  const owners = new Map<string, { name: string; project: boolean; avatar: ReactNode }>();
  const projectKey = (id: string, environment?: string | null) => JSON.stringify([environment, id]);
  for (const persona of personas) {
    const key =
      persona.projectBot && persona.projectId
        ? projectKey(persona.projectId, environmentId)
        : `persona:${persona.id}`;
    owners.set(key, {
      name: persona.name,
      project: Boolean(persona.projectBot),
      avatar: <PersonaIcon persona={persona} className="size-4 shrink-0 rounded-sm" />,
    });
  }
  for (const row of background) {
    if (!row.project) continue;
    const key = projectKey(row.project.id, row.agent?.environmentId ?? row.project.environmentId);
    if (!owners.has(key))
      owners.set(key, {
        name: row.project.title,
        project: true,
        avatar: <ProjectFavicon project={row.project} className="size-4" />,
      });
  }
  const knownOwners = [...owners.values()];
  if (background.every((row) => row.project) && knownOwners.length) {
    if (knownOwners.length === 1) {
      const owner = knownOwners[0]!;
      const name =
        owner.project && owner.name.trim().toLowerCase() === nickname.trim().toLowerCase()
          ? `${owner.name} project`
          : owner.name;
      return { name, label: `${name} is working`, avatar: owner.avatar };
    }
    if (knownOwners.every((owner) => owner.project)) {
      return {
        name: "project",
        label: "Project activity",
        avatar: <LayersIcon aria-hidden className="size-4" />,
      };
    }
  }
  return {
    name: "current",
    label: "Current activity",
    avatar: <LayersIcon aria-hidden className="size-4" />,
  };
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
          working:
            root.working || (!root.waitingForWorkers && personaWorkerActive(live?.status ?? "")),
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
      attention: agent.attention,
      agent,
      paused: isPausedWorker(agent),
    });
  const pill = personaActivityPill(roots, [...workers.values()], persona.projectBot);
  return {
    roots,
    workers,
    ...pill,
    running: pill.active,
    active: pill.active || Boolean(persona.teams?.length),
  };
}

function PersonaActivityDetails({
  persona,
  roots,
  workers,
  count,
  projectAgents,
  environmentId,
  close,
  onAgentAction,
}: ReturnType<typeof personaDetails> & {
  persona: PersonaSummary;
  projectAgents?: Agent[];
  environmentId?: string;
  close: () => void;
  onAgentAction: (agent: Agent) => Promise<void>;
}) {
  const navigation = useContext(LocalNavigationContext);
  const { pending, error, act } = useActivityAction(onAgentAction);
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
      projectAgents?.find((agent) => agent.threadId === threadId) ??
      worker?.agent ??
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
      {persona.teams?.map((team) => (
        <div key={team.owner} className="py-1">
          <h3 className="px-2 pb-1.5 text-ui-xs font-medium text-muted-foreground">{team.title}</h3>
          {team.assignments.map((task) => (
            <details key={task.id} className="group/assignment">
              <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-md px-2 py-2 hover:bg-foreground/5 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                <ProviderIcon driverKind={task.provider} className="size-5" />
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-ui font-medium leading-snug">
                    {task.title}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 text-ui-xs text-muted-foreground">
                    {task.provider && <span>{providerLabel(task.provider)} ·</span>}
                    <span>{teamStatus[task.status] ?? task.status}</span>
                  </span>
                </span>
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-3.5 text-muted-foreground group-open/assignment:rotate-90"
                />
              </summary>
              <div className="space-y-1.5 px-2 pb-2 pl-9 text-ui-xs">
                {task.files.map((file) => (
                  <p key={file.path} className="break-all text-muted-foreground">
                    {file.path}
                  </p>
                ))}
                {task.threadId && navigation && environmentId ? (
                  <button
                    type="button"
                    className="text-foreground underline decoration-border underline-offset-4 hover:decoration-current"
                    onClick={() => visit(task.threadId!)}
                  >
                    Open worker thread
                  </button>
                ) : (
                  task.detail && <p className="break-words">{task.detail}</p>
                )}
              </div>
            </details>
          ))}
        </div>
      ))}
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
                    : "Ready")}
              {root.working && !root.attention && root.startedAt && (
                <AgentElapsed status="running" startedAt={root.startedAt} />
              )}
            </span>
          </span>
        </button>
      ))}
      {persona.projectBot && count > 0 && (
        <span className="px-2 pt-1.5 text-ui-xs font-medium text-muted-foreground">
          {count === 1 ? "Worker" : `${count} workers`}
        </span>
      )}
      {[...workers.values()].map((worker) => {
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
