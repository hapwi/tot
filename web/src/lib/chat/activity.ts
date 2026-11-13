import type { TurnItem } from "./projection";
const WORKSPACE_PREPARATION = "Preparing workspace";
export function isActivityItem(item: TurnItem): boolean {
  switch (item.type) {
    case "command_execution":
      return item.input !== WORKSPACE_PREPARATION;
    case "reasoning":
      return item.text.trim() !== "";
    case "file_change":
    case "file_search":
    case "web_search":
    case "dynamic_tool":
    case "approval_request":
    case "user_input_request":
    case "subagent":
      return true;
    case "error":
      // A provider retry that recovered is noise once the turn went on.
      if (item.retry && item.status === "completed") return false;
      return !(item.status === "cancelled" && item.failure.code === "workspace_preparation_failed");
    default:
      return false;
  }
}
