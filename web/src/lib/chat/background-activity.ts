import type { ChatSubagent } from "../../../../src/chat/contracts.ts";
import type { Agent } from "../api.ts";

export type BackgroundActivityItem = {
  id: string;
  title: string;
  driver: string | null;
  model: string | null;
  label: string;
  spinning: boolean;
  attention: boolean;
  detail: string | null;
};

const active = new Set(["pending", "queued", "preparing", "starting", "running", "waiting"]);
const terminalAttention = new Set(["failed", "interrupted"]);

/** Friendly summaries of public task intent and tool events, never private reasoning text. */
export function activityCaption(input: {
  request?: string;
  title?: string;
  progress?: string | null;
  latest?: { type: string; status?: string; toolName?: string | null };
}): string {
  if (input.latest?.type === "compaction" && input.latest.status === "running")
    return "Refreshing memory";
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
      model: child.modelSelection?.model ?? child.model,
      detail: child.progress?.trim() || null,
      ...state,
      ...(!state.attention ? { label: activityCaption({ title, progress: child.progress }) } : {}),
    });
  }
  for (const agent of input.agents) {
    if (
      !agent.ownedByTot ||
      !agent.runId ||
      !active.has(agent.status) ||
      childThreads.has(`${agent.environmentId}:${agent.threadId}`)
    )
      continue;
    rows.push({
      id: `agent:${agent.environmentId ?? ""}:${agent.threadId}`,
      title: agent.title || "Project work",
      driver: agent.driverKind,
      model: agent.model,
      detail: null,
      ...presentation(
        agent.status,
        agent.role === "research" ? "Research" : agent.title,
        input.agentsLive,
        agent.attention === "question",
      ),
    });
  }
  // The main conversation and its independent workers can execute at the same time.
  const coordinator = input.coordinator;
  if (coordinator && active.has(coordinator.status)) {
    rows.unshift({
      id: `coordinator:${coordinator.id}`,
      title: coordinator.title,
      driver: coordinator.driver,
      model: coordinator.model,
      detail: null,
      ...presentation(coordinator.status, coordinator.title, input.chatLive),
      ...(input.chatLive
        ? {
            label: activityCaption({ request: coordinator.request, latest: coordinator.latest }),
          }
        : {}),
    });
  }
  return rows;
}
