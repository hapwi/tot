import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

const activityTypes = new Set<OrchestrationV2TurnItem["type"]>([
  "command_execution", "file_change", "file_search", "web_search", "dynamic_tool",
  "todo_list", "proposed_plan", "subagent",
]);

export function isWorkerProgressItem(row: {
  visibility: "local" | "inherited" | "synthetic";
  item: {
    type: OrchestrationV2TurnItem["type"];
    toolName?: string | null;
    nativeItemRef?: Pick<NonNullable<OrchestrationV2TurnItem["nativeItemRef"]>, "driver" | "nativeId"> | null;
  };
}): boolean {
  if (row.item.type === "assistant_message") {
    const ref = row.item.nativeItemRef;
    // Claude's legacy pre-tool heuristic can promote a thinking block to an assistant row.
    return !(ref?.driver === "claudeAgent" && /:thinking:\d+$/u.test(ref.nativeId));
  }
  if (row.item.type === "user_message") return true;
  if (row.visibility !== "local" || !activityTypes.has(row.item.type)) return false;
  if (row.item.type !== "dynamic_tool") return true;
  const name = row.item.toolName?.split(/__|[./]/u).at(-1)?.toLowerCase() ?? "";
  return !/^(?:(?:worker_)?t3_(?:thread_|queue|context)|tot_(?:message_tot|requests|project_workers|worker_control|report)|delegate_task$|task_(?:status|cancel)$)/u.test(name);
}

export function workerProgressStatus(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem["status"] {
  return item.type === "command_execution" && item.status === "completed" &&
      typeof item.exitCode === "number" && item.exitCode !== 0
    ? "failed"
    : item.status;
}

function commandLabel(input: unknown) {
  const command = typeof input === "string" ? input :
    typeof input === "object" && input !== null && "command" in input && typeof input.command === "string"
      ? input.command
      : "";
  const lead = command.trim().replace(/^(?:(?:\/usr)?\/bin\/)?(?:sh|bash|zsh) -lc ['"]/u, "");
  if (/^(?:rg|grep|find)(?:\s|$)/u.test(lead)) return "File search";
  if (/^git(?:\s|$)/u.test(lead)) return "Git command";
  if (/^(?:cargo|npm|bun|pnpm|yarn) (?:run )?(?:test|check|lint|typecheck)(?:\s|$)/u.test(lead))
    return "Run checks";
  if (/^(?:node|python3?|ruby)(?:\s|$)/u.test(lead)) return "Run script";
  return "Command";
}

export function workerProgressDescription(item: OrchestrationV2TurnItem): {
  title: string;
  detail: string | null;
} | null {
  const describe = (title: string, detail: string | null = null) => ({ title, detail });
  switch (item.type) {
    case "command_execution":
      return describe(commandLabel(item.input), item.exitCode === undefined ? null : `Exit code ${item.exitCode}`);
    case "file_change": return describe("File edit");
    case "file_search": return describe("File search");
    case "web_search": return describe("Web search");
    case "subagent": return describe("Subagent");
    case "todo_list":
    case "proposed_plan": return describe("Plan update");
    case "dynamic_tool": {
      // Free-form names can encode arguments. Describe only exact known operations.
      const name = item.toolName;
      if (name === "Read") return describe("File read");
      if (name === "Glob" || name === "Grep") return describe("File search");
      if (name === "Bash" || name === "functions.exec") return describe(commandLabel(item.input));
      if (name === "Edit" || name === "Write" || name === "apply_patch") return describe("File edit");
      if (name === "WebSearch") return describe("Web search");
      return describe("Tool call");
    }
    default: return null;
  }
}
