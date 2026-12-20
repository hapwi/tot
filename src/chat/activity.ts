import { imageGenerationState } from "../shared/image-generation.ts";
import { isRecord } from "../shared/json.ts";
const titles: Record<string, string> = {
  subagent: "Subagent working",
  command_execution: "Run command",
  file_change: "Edit files",
  dynamic_tool: "Use tool",
  mcp_tool_call: "Use tool",
  reasoning: "Thinking",
  todo_list: "Update plan",
  proposed_plan: "Plan",
};

// Tool inputs, outputs and reasoning text stay out of the public feed.
export function publicChatActivity(
  item: unknown,
  previous: { createdAt?: string } | null | undefined,
  observedAt: string,
) {
  if (
    !isRecord(item) ||
    typeof item.type !== "string" ||
    !titles[item.type] ||
    typeof item.id !== "string"
  )
    return null;
  const tool =
    typeof item.toolName === "string" && /^[\w.:/-]{1,160}$/.test(item.toolName)
      ? item.toolName.split(/__|\./).at(-1)?.replaceAll("_", " ")
      : null;
  const status =
    typeof item.status === "string"
      ? item.status
      : item.streaming === true
        ? "running"
        : item.streaming === false
          ? "completed"
          : null;
  return {
    itemId: item.id,
    type: item.type,
    title: tool || titles[item.type],
    status,
    ...(imageGenerationState({ type: item.type, toolName: item.toolName, status: item.status })?.status === "running"
      ? { generatingImage: true as const }
      : {}),
    createdAt:
      previous?.createdAt ?? (typeof item.startedAt === "string" ? item.startedAt : observedAt),
  };
}

const settled = new Set(["completed", "failed", "cancelled", "canceled", "interrupted", "declined"]);
const phrases: [RegExp, string][] = [
  [/search|google|lookup/, "Searching the web…"],
  [/fetch|browser|preview|navigate|page/, "Browsing…"],
  [/delegate task|worker thread launch|thread launch|assignment|route|dispatch/, "Starting a worker…"],
  [/thread send|worker control/, "Updating a worker…"],
  [/act as|personas|specialist|consult/, "Asking a teammate…"],
  [/project status|project overview|project evidence|project files|context|status/, "Looking into it…"],
  [/memory|remember|recall/, "Checking memory…"],
  [/routine|schedule/, "Updating routines…"],
  [/usage|limits/, "Checking usage…"],
  [/pull request|\bpr\b|review/, "Checking pull requests…"],
  [/image/, "Making an image…"],
];

/**
 * What the coordinator is doing right now, as a short phrase, from its active request's own
 * recorded activity: the latest step while it runs, or thinking between steps.
 */
export function chatStep(activity: { type?: string; title?: string; status?: string | null }[]) {
  const latest = activity.at(-1);
  if (!latest || settled.has(latest.status ?? "")) return "Thinking…";
  switch (latest.type) {
    case "reasoning": return "Thinking…";
    case "command_execution": return "Running a command…";
    case "file_change": return "Editing files…";
    case "subagent": return "Delegating…";
    case "todo_list":
    case "proposed_plan": return "Planning…";
  }
  const title = (latest.title ?? "").toLowerCase();
  return phrases.find(([pattern]) => pattern.test(title))?.[1] ?? "Working on it…";
}

// Project chats share the coordinator's public step vocabulary. A tool name
// or payload must never become the status text sent to a client.
export function projectStep(
  items: readonly { runId?: string | null; type: string; toolName?: unknown; status?: unknown }[],
  runId: string,
  tasks: readonly {
    runId?: string | null;
    origin?: string;
    completionDelivery?: { state: string; observedByRunId: string | null } | null;
  }[] = [],
) {
  if (tasks.some(task => task.runId === runId && task.origin === "app_owned" &&
      task.completionDelivery?.state === "claimed" && !task.completionDelivery.observedByRunId))
    return "Worker result queued";
  const item = items.findLast(i => i.runId === runId);
  if (!item || item.type === "user_message") return "Waiting for first reply…";
  if (item.type === "assistant_message") return "Responding…";
  const activity = publicChatActivity(item, null, "");
  return activity ? chatStep([activity]) : "Project lead working…";
}
