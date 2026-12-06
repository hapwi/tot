import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { workerCommand, workerFileName } from "./workerCommand.ts";

const activityTypes = new Set<OrchestrationV2TurnItem["type"]>([
  "command_execution", "file_change", "file_search", "web_search", "dynamic_tool",
  "todo_list", "proposed_plan", "subagent", "error",
]);

export function isWorkerMessageCandidate({ item }: { item: { type: OrchestrationV2TurnItem["type"] } }): boolean {
  return item.type === "user_message" || item.type === "assistant_message";
}

export function isWorkerConversation({ item }: {
  item: { type: OrchestrationV2TurnItem["type"]; createdBy?: string | null };
}): boolean {
  return item.type === "assistant_message" || (item.type === "user_message" && item.createdBy !== "system");
}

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

type WorkerContext = {
  preview?: string;
  detail?: string;
  outcome?: "no_matches" | "recovered" | "declined";
};

type WorkerStep = {
  title: string;
  status: OrchestrationV2TurnItem["status"];
  detail: string | null;
  context?: WorkerContext;
};

function safeFiles(values: readonly unknown[]): string | undefined {
  const files = [...new Set(values.slice(0, 8).flatMap((value) => workerFileName(value) ?? []))];
  return files.length ? files.slice(0, 3).join(", ") : undefined;
}

const knownTools = new Map([
  ["Read", "File read"], ["Glob", "File search"], ["Grep", "File search"],
  ["Edit", "File edit"], ["Write", "File edit"], ["apply_patch", "File edit"],
  ["WebSearch", "Web search"], ["WebFetch", "Fetch web page"], ["functions.exec", "Run tools"],
  ["tot_browser_open", "Open browser"], ["tot_browser_act", "Use browser"],
  ["tot_browser_snapshot", "Inspect browser"], ["tot_browser_screenshot", "Capture browser"],
]);

export function workerProgressDescription(item: OrchestrationV2TurnItem): WorkerStep | null {
  const describe = (
    title: string, context?: WorkerContext, detail: string | null = null, status = item.status,
  ): WorkerStep => ({ title, status, detail, ...(context ? { context } : {}) });

  switch (item.type) {
    case "command_execution": {
      const command = workerCommand(item.input);
      // Codex reports every nonzero exit as failed, even when rg just found nothing.
      const codexExit = item.status === "failed" && item.attemptFailureSource === "codex-completion" &&
        item.nativeItemRef?.driver === "codex" && item.nativeItemRef.strength === "strong";
      const noMatches = (item.status === "completed" || codexExit) && item.exitCode === 1 &&
        command.simpleRg && item.output === "" && item.outputIndicatesFailure !== true &&
        item.toolNonExecutionKind === undefined;
      const status = noMatches ? "completed" : item.status === "completed" &&
        item.exitCode !== undefined && item.exitCode !== 0 ? "failed" : item.status;
      const outcome = item.toolNonExecutionKind === "declined" ? "declined"
        : noMatches ? "no_matches" : undefined;
      return describe(command.title, {
        ...(command.preview ? { preview: command.preview } : {}),
        ...(outcome ? { outcome } : {}),
        ...(status === "failed" && item.exitCode === undefined ? { detail: "No exit code recorded" } : {}),
      }, item.exitCode === undefined ? null : `Exit code ${item.exitCode}`, status);
    }
    case "file_change": {
      const preview = safeFiles(item.changes?.length ? item.changes.slice(0, 8).map(({ path }) => path) : [item.fileName]);
      const detail = item.changes && item.changes.length > 1
        ? `${item.changes.length} files reported`
        : item.additions !== undefined && item.deletions !== undefined
          ? `+${item.additions} / −${item.deletions} lines` : undefined;
      return describe("File edit", { ...(preview ? { preview } : {}), ...(detail ? { detail } : {}) });
    }
    case "file_search": {
      const preview = item.results ? safeFiles(item.results.slice(0, 8).map(({ fileName }) => fileName)) : undefined;
      const detail = item.results?.length ? `${item.results.length} results reported` : undefined;
      return describe("File search", {
        ...(preview ? { preview } : {}), ...(detail ? { detail } : {}),
        ...(item.status === "completed" && item.results?.length === 0 ? { outcome: "no_matches" } : {}),
      });
    }
    case "web_search": return describe("Web search", item.results?.length
      ? { detail: `${item.results.length} results reported` } : undefined);
    case "subagent": return describe("Subagent");
    case "todo_list":
    case "proposed_plan": return describe("Plan update");
    case "error": {
      if (!item.retry) return describe("Provider error");
      const { attempt, maxAttempts } = item.retry;
      return describe("Provider retry", {
        detail: maxAttempts === null ? `Attempt ${attempt}` : `Attempt ${attempt} of ${maxAttempts}`,
        ...(item.status === "completed" ? { outcome: "recovered" } : {}),
      });
    }
    case "dynamic_tool": {
      const name = (item.toolName ?? "").replace(/^(?:mcp__)?tot(?:__|\.)/u, "");
      const outcome = item.toolNonExecutionKind === "declined" ? "declined" : undefined;
      if (name === "Bash" || name === "shell" || name === "exec_command" || name === "functions.exec_command") {
        const command = workerCommand(item.input);
        return describe(command.title, {
          ...(command.preview ? { preview: command.preview } : {}), ...(outcome ? { outcome } : {}),
        });
      }
      const args = item.input;
      const preview = ["Read", "Edit", "Write", "Glob", "Grep"].includes(name) &&
        typeof args === "object" && args !== null
        ? workerFileName("file_path" in args ? args.file_path : "path" in args ? args.path : undefined)
        : undefined;
      return describe(knownTools.get(name) ?? "Tool call", {
        ...(knownTools.has(name) ? { detail: name } : {}),
        ...(preview ? { preview } : {}), ...(outcome ? { outcome } : {}),
      });
    }
    default: return null;
  }
}
