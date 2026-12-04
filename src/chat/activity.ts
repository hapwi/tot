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
