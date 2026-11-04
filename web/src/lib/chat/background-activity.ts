import type { ChatSubagent } from "../../../../src/chat/contracts.ts";
import type { Agent, Project, WorkSummaryItem } from "../api.ts";

import { taskListStatus, taskVisible, taskWorking, taskBlocked } from "../task-presentation.ts";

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
  task?: WorkSummaryItem;
};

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

/** Project work shares a card while each task and worker keeps its identity. */
export function groupBackgroundActivity(rows: readonly BackgroundActivityItem[]) {
  const groups = new Map<
    string,
    { id: string; row: BackgroundActivityItem; members: BackgroundActivityItem[] }
  >();
  for (const row of rows) {
    const id = row.project
      ? `project:${JSON.stringify([row.project.environmentId ?? null, row.project.id])}`
      : row.id;
    const group = groups.get(id);
    if (group) {
      group.members.push(row);
      if ((row.attention && !group.row.attention) ||
          (!group.row.attention && row.spinning && !group.row.spinning)) group.row = row;
    } else groups.set(id, { id, row, members: [row] });
  }
  return [...groups.values()];
}

/** Keep accepted work inspectable when its worker pauses, finishes or has not started. */
export function projectWorkActivity(
  rows: readonly BackgroundActivityItem[],
  tasks: readonly WorkSummaryItem[],
  projects: readonly Project[],
  now: number,
): BackgroundActivityItem[] {
  const visible = tasks.filter((task) => taskVisible(task, now));
  const represented = new Set<string>();
  const result = rows.map((row) => {
    const agent = row.agent;
    if (!agent) return row;
    const task = visible.find((task) => task.threads.some((thread) =>
      thread.threadId === agent.threadId &&
      (thread.environmentId ?? null) === (agent.environmentId ?? null)));
    if (!task) return row;
    represented.add(task.id);
    const status = taskListStatus(task);
    return { ...row, task, detail: task.reason ?? task.next,
      ...(taskBlocked(task) || status.state === "failed"
        ? { attention: true, label: `${task.project || "Workspace"} · ${status.label}` }
        : {}) };
  });
  for (const task of visible) {
    if (represented.has(task.id)) continue;
    const environments = new Set(task.threads.map((thread) => thread.environmentId ?? null));
    const candidates = projects.filter((project) => project.id === task.projectId &&
      (!project.environmentId || environments.has(project.environmentId)));
    const project = candidates.length === 1 ? candidates[0] : task.projectId ? {
      id: task.projectId, title: task.project,
      ...(environments.size === 1 && task.threads[0]?.environmentId
        ? { environmentId: task.threads[0].environmentId } : {}),
    } : undefined;
    const status = taskListStatus(task);
    result.push({
      id: `task:${task.id}`, title: task.title, task, project,
      driver: null, model: null,
      label: `${task.project || "Workspace"} · ${status.label}`,
      detail: task.reason ?? task.next,
      spinning: taskWorking(task),
      attention: taskBlocked(task) || status.state === "failed",
    });
  }
  return result;
}

const active = new Set(["pending", "queued", "preparing", "starting", "running", "waiting"]);
const terminalAttention = new Set(["failed", "interrupted"]);

/** Friendly summaries of public task intent and tool events, never private reasoning text. */
export function activityCaption(input: {
  request?: string;
  title?: string;
  progress?: string | null;
  latest?: { type: string; status?: string; toolName?: string | null };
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

/** Intent is not evidence that the provider has begun inspecting or working. */
export function coordinatorActivityCaption(latest?: { type: string; status?: string }, name = "Tot") {
  if (latest?.type === "reasoning" && ["running", "in_progress"].includes(latest.status ?? ""))
    return "Thinking";
  return `${name.trim() || "Tot"} is working`;
}

function presentation(status: string, title: string, connected: boolean, needsAnswer = false) {
  if (!connected) return { label: "Connection lost", spinning: false, attention: true };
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
  chatLive: boolean;
  agentsLive: boolean;
  coordinator?: {
    id: string;
    title: string;
    driver: string | null;
    model: string;
    status: string;
    request?: string;
    latest?: { type: string; status?: string; toolName?: string | null };
  };
}): BackgroundActivityItem[] {
  const rows: BackgroundActivityItem[] = [];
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
    const state = presentation(child.status, title, input.chatLive);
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
      ...(!state.attention ? { label: activityCaption({ title, progress: child.progress }) } : {}),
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
    const project =
      candidates.length === 1
        ? candidates[0]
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
      input.agentsLive,
      agent.attention === "question",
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
        ? { label: project ? `Paused in ${project.title}` : "Paused", spinning: false, attention: false }
        : project
          ? {
              label: state.attention
                ? `${project.title} · ${state.label}`
                : `Working in ${project.title}`,
            }
          : {}),
    });
  }
  // The main conversation and its independent workers can execute at the same time.
  const coordinator = input.coordinator;
  if (coordinator && active.has(coordinator.status) && coordinator.latest?.type !== "assistant_message") {
    rows.unshift({
      id: `coordinator:${coordinator.id}`,
      title: coordinator.title,
      driver: coordinator.driver,
      model: coordinator.model,
      detail: null,
      ...presentation(coordinator.status, coordinator.title, input.chatLive),
      ...(input.chatLive
        ? {
            label: coordinatorActivityCaption(coordinator.latest, coordinator.title),
          }
        : {}),
    });
  }
  return rows;
}
