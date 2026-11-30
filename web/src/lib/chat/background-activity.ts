import type { ChatThreadState } from "./thread.ts";
import type { ChatSubagent } from "../../../../src/chat/contracts.ts";
import type { Agent, Project } from "../api.ts";
import type { PersonaSummary } from "../act-as.ts";
import { personaActivityWorkers, personaThreads } from "../persona-presentation.ts";
import { isProjectBotRecipient, type PersonaSend } from "./persona-outbox.ts";
export { waitingForDelegation } from "../../../../src/shared/live-thread.ts";

export type BackgroundActivityItem = {
  id: string;
  title: string;
  driver: string | null;
  model: string | null;
  label: string;
  spinning: boolean;
  attention: boolean;
  detail: string | null;
  project?: Project;
  status?: string;
  startedAt?: string | null;
  completedAt?: string | null;
  agent?: Agent;
};

export function projectBotDeliveryActivity(
  sends: readonly PersonaSend[],
  personas: readonly Pick<PersonaSummary, "id" | "name" | "projectId" | "projectBot" | "queued">[],
) {
  const bots = personas.filter((persona) => persona.projectBot);
  const rows = new Map<string, { name: string; label: string }>();
  for (const bot of bots)
    if (bot.queued) rows.set(bot.id, { name: bot.name, label: `Queued for ${bot.name}` });
  for (const send of sends) {
    const { recipient, phase } = send;
    if (
      (phase !== "sending" && !(phase === "accepted" && send.awaitingActivity)) ||
      !isProjectBotRecipient(recipient)
    ) continue;
    const bot = bots.find((item) =>
      item.id === recipient.id || (item.projectId && `project:${item.projectId}` === recipient.id),
    );
    const id = bot?.id ?? recipient.id;
    const name = bot?.name ?? recipient.name;
    if (phase === "sending") rows.set(id, { name, label: `Sending to ${name}` });
    else if (!rows.has(id)) rows.set(id, { name, label: `Received by ${name}` });
  }
  return rows;
}

/** Worker and persona execution belong to their own cards, independent of Tot's foreground turn. */
export function activityWorking(input: {
  foregroundWorking: boolean;
  rows: readonly BackgroundActivityItem[];
  personas: readonly Pick<PersonaSummary, "working" | "attention" | "threads" | "workers">[];
}) {
  return {
    tot: input.foregroundWorking,
    personas: input.personas.some((persona) =>
      personaActivityWorkers(persona.workers).length > 0 ||
      (persona.threads?.length
        ? persona.threads.some((thread) => thread.working && !thread.attention)
        : persona.working && !persona.attention),
    ),
  };
}

/** Follow native parent links within one environment; never group by persona names. */
export function personaThreadAgents(
  agents: readonly Agent[],
  rootId: string,
  environmentId: string,
  includePaused = false,
) {
  const descendants = new Set([rootId]);
  const matches = new Map<string, Agent>();
  for (let pass = 0; pass < agents.length; pass++) {
    let added = false;
    for (const agent of agents) {
      if (
        agent.threadId === rootId ||
        agent.environmentId !== environmentId ||
        matches.has(agent.threadId) ||
        !agent.parentThreadId ||
        !descendants.has(agent.parentThreadId)
      )
        continue;
      matches.set(agent.threadId, agent);
      descendants.add(agent.threadId);
      added = true;
    }
    if (!added) break;
  }
  return [...matches.values()].filter(
    (agent) =>
      active.has(agent.status) || agent.attention || (includePaused && isPausedWorker(agent)),
  );
}

export const isPausedWorker = (agent: Pick<Agent, "resumable" | "stopMode" | "status">) =>
  !active.has(agent.status) && agent.resumable === true && agent.stopMode !== "stop";

/** A bot owns only its recorded threads and the workers linked to them on this host. */
export function projectBotActivityAgents(
  persona: Pick<
    PersonaSummary,
    "threads" | "threadId" | "workers" | "working" | "attention" | "startedAt"
  >,
  agents: readonly Agent[],
  environmentId: string,
) {
  const roots = personaThreads(persona);
  if (!roots.length) return [];
  const ids = new Set([
    ...roots.map((root) => root.threadId),
    ...(persona.workers ?? []).map((worker) => worker.threadId),
  ]);
  for (const root of roots)
    for (const child of personaThreadAgents(agents, root.threadId, environmentId, true))
      ids.add(child.threadId);
  return agents.filter((agent) => agent.environmentId === environmentId && ids.has(agent.threadId));
}

/** Remove only a leading project label, keeping the saved thread title intact. */
export function activityTitle(title: string, project?: Project) {
  if (!project) return title;
  const colon = title.indexOf(":");
  if (colon < 0) return title;
  const normalize = (value: string) =>
    value
      .trim()
      .toLowerCase()
      .replace(/[-_]\d+$/, "")
      .replace(/[-_\s]/g, "");
  return normalize(title.slice(0, colon)) === normalize(project.title)
    ? title.slice(colon + 1).trim() || title
    : title;
}

/** Only regular T3 workers share a project card; their thread identities stay intact. */
export function groupBackgroundActivity(rows: readonly BackgroundActivityItem[]) {
  const groups = new Map<
    string,
    { id: string; row: BackgroundActivityItem; members: BackgroundActivityItem[] }
  >();
  for (const row of rows) {
    const id = row.project
      ? `project:${JSON.stringify([row.agent?.environmentId ?? row.project.environmentId ?? null, row.project.id])}`
      : row.id;
    const group = groups.get(id);
    if (group) {
      group.members.push(row);
      if (row.attention && !group.row.attention) group.row = row;
    } else groups.set(id, { id, row, members: [row] });
  }
  return [...groups.values()];
}

const active = new Set(["pending", "queued", "preparing", "starting", "running", "waiting"]);
const terminalAttention = new Set(["failed", "interrupted"]);

/** Friendly summaries of public task intent and tool events, never private reasoning text. */
export function activityCaption(input: {
  request?: string;
  title?: string;
  progress?: string | null;
  latest?: { type: string; status?: string; toolName?: string | null; retry?: unknown };
}): string {
  const intent = `${input.request ?? ""} ${input.title ?? ""}`.slice(0, 800);
  const introducing =
    /\b(who are you|introduce yourself|what do you do|tell me about yourself)\b/i.test(intent);
  // A job keeps its public intent caption through tools, streaming and synthesis.
  const context = intent;
  if (introducing) return "Introducing myself";
  if (/\b(research|investigat|explor|look into|dig)/i.test(context)) return "Looking into it";
  if (/\b(review|inspect|compar|check|test|verify)/i.test(context)) return "Checking details";
  if (/\b(write|draft|explain)/i.test(context)) return "Finding the words";
  if (/\b(fix|improv|implement|build|redesign)/i.test(context)) return "Working on details";
  return "Working through it";
}

/** Keep normal startup quiet, like T3's working row; distinguish observed thinking and recovery. */
export function coordinatorActivityCaption(
  latest?: { type: string; status?: string; retry?: unknown },
  name = "Tot",
) {
  if (latest?.type === "error" && latest.retry && latest.status === "running")
    return "Reconnecting to the model";
  if (latest?.type === "reasoning" && ["running", "in_progress"].includes(latest.status ?? ""))
    return "Thinking";
  return `${name.trim() || "Tot"} is working`;
}

function presentation(
  status: string,
  title: string,
  connection: ChatThreadState["status"],
  needsAnswer = false,
) {
  if (connection === "connecting" || connection === "synchronizing")
    return {
      label: connection === "connecting" ? "Connecting conversation" : "Syncing conversation",
      spinning: true,
      attention: false,
    };
  if (connection !== "live") return { label: "Connection lost", spinning: false, attention: true };
  if (needsAnswer) return { label: "Needs your answer", spinning: false, attention: true };
  if (status === "failed") return { label: "Hit a problem", spinning: false, attention: true };
  if (status === "interrupted") return { label: "Interrupted", spinning: false, attention: true };
  // Keep the task's activity label stable across routine scheduling and handoff states.
  return {
    label: activityCaption({ title }),
    spinning: ["preparing", "starting", "running"].includes(status),
    attention: false,
  };
}

/** Uses reported execution only. A finished parent turn does not finish an independent child. */
export function backgroundActivity(input: {
  children: readonly ChatSubagent[];
  agents: readonly Agent[];
  projects?: readonly Project[];
  chatEnvironmentId?: string;
  latestRunId?: string | null;
  chatStatus: ChatThreadState["status"];
  agentsLive: boolean;
  coordinator?: {
    id: string;
    title: string;
    driver: string | null;
    model: string;
    status: string;
    request?: string;
    latest?: { type: string; status?: string; toolName?: string | null; retry?: unknown };
  };
}): BackgroundActivityItem[] {
  const rows: BackgroundActivityItem[] = [];
  // A resync replays the conversation the client already shows. The composer announces it, so
  // conversation rows keep their last known state instead of leaving and returning.
  const chatStatus = input.chatStatus === "synchronizing" ? "live" : input.chatStatus;
  const childThreads = new Set(
    input.children.flatMap((child) =>
      child.childThreadId ? [`${input.chatEnvironmentId}:${child.childThreadId}`] : [],
    ),
  );
  for (const child of input.children) {
    if (
      !active.has(child.status) &&
      !(terminalAttention.has(child.status) && child.runId && child.runId === input.latestRunId)
    )
      continue;
    const title = child.title?.trim() || "Background task";
    const state = presentation(child.status, title, chatStatus);
    rows.push({
      id: `child:${child.id}`,
      title,
      driver: child.driver,
      model: String(child.modelSelection?.model ?? child.model ?? "") || null,
      detail: child.progress?.trim() || null,
      status: child.status,
      startedAt: child.startedAt,
      completedAt: child.completedAt,
      ...state,
      ...(chatStatus === "live" && !state.attention
        ? { label: activityCaption({ title, progress: child.progress }) }
        : {}),
    });
  }
  for (const agent of input.agents) {
    if (
      !agent.ownedByTot ||
      (!agent.runId && agent.status !== "preparing" && agent.status !== "starting") ||
      (!active.has(agent.status) && (!agent.resumable || agent.stopMode === "stop")) ||
      childThreads.has(`${agent.environmentId}:${agent.threadId}`)
    )
      continue;
    const candidates = (input.projects ?? []).filter(
      (project) =>
        project.id === agent.projectId &&
        (!project.environmentId || project.environmentId === agent.environmentId),
    );
    // A worker without a reported environment still names its project; one project with that id is it.
    const byId = (input.projects ?? []).filter((project) => project.id === agent.projectId);
    const project =
      candidates.length === 1
        ? candidates[0]
        : !candidates.length && !agent.environmentId && byId.length === 1
          ? byId[0]
          : agent.projectId && agent.projectTitle
            ? {
                id: agent.projectId,
                title: agent.projectTitle,
                environmentId: agent.environmentId ?? undefined,
              }
            : undefined;
    const state = presentation(
      agent.status,
      agent.role === "research" ? "Research" : agent.title,
      input.agentsLive ? "live" : "disconnected",
      Boolean(agent.attention),
    );
    rows.push({
      id: `agent:${agent.environmentId ?? ""}:${agent.threadId}`,
      title: activityTitle(agent.title || "Project work", project),
      driver: agent.driverKind,
      model: agent.model,
      detail: null,
      project,
      agent,
      status: agent.status,
      startedAt: agent.startedAt,
      completedAt: agent.completedAt,
      ...state,
      ...(agent.resumable && !active.has(agent.status)
        ? {
            label: project ? `Paused in ${project.title}` : "Paused",
            spinning: false,
            attention: false,
          }
        : project
          ? {
              label: state.attention
                ? `${project.title} · ${state.label}`
                : `Working in ${project.title}`,
            }
          : {}),
    });
  }
  // The main conversation and its independent workers can execute at the same time. Tot's own row
  // lasts for the whole run: an interim reply between tool calls does not end the work.
  const coordinator = input.coordinator;
  if (coordinator && active.has(coordinator.status)) {
    rows.unshift({
      id: `coordinator:${coordinator.id}`,
      title: coordinator.title,
      driver: coordinator.driver,
      model: coordinator.model,
      detail: null,
      ...presentation(coordinator.status, coordinator.title, chatStatus),
      ...(chatStatus === "live"
        ? {
            label: coordinatorActivityCaption(coordinator.latest, coordinator.title),
          }
        : {}),
    });
  }
  return rows;
}
