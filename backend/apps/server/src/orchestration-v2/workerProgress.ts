import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { workerActivityText } from "../../../../packages/shared/src/workerActivityText.ts";
import { workerCommand, workerFileName } from "./workerCommand.ts";

const activityTypes = new Set<OrchestrationV2TurnItem["type"]>([
  "command_execution", "file_change", "file_search", "web_search", "dynamic_tool",
  "todo_list", "proposed_plan", "subagent", "error", "notification", "approval_request",
  "user_input_request", "checkpoint", "run_interrupt_request", "run_interrupt_result",
  "system_notice", "compaction", "handoff", "fork", "thread_created", "secret_request",
]);

export function isWorkerMessageCandidate({ item }: { item: { type: OrchestrationV2TurnItem["type"] } }): boolean {
  return item.type === "user_message" || item.type === "assistant_message";
}

export function isWorkerConversation({ item }: {
  item: { type: OrchestrationV2TurnItem["type"]; createdBy?: string | null };
}): boolean {
  return item.type === "assistant_message" || (item.type === "user_message" && item.createdBy !== "system");
}

type ReasoningSource = "summary" | "thinking";
type WorkerItemIdentity = {
  id?: string;
  workerReasoning?: ReasoningSource;
  nativeItemRef?: Pick<NonNullable<OrchestrationV2TurnItem["nativeItemRef"]>, "driver" | "nativeId"> | null;
};

function reasoningSource(item: WorkerItemIdentity): ReasoningSource | undefined {
  const ref = item.nativeItemRef;
  if (ref?.driver === "codex") {
    if (item.workerReasoning === "summary") return "summary";
    // Stored Codex rows use separate identities for the summary and raw content streams.
    const prefix = "turn-item:provider:codex:native-item:";
    if (!item.id?.startsWith(prefix)) return undefined;
    try {
      const part: unknown = JSON.parse(decodeURIComponent(item.id.slice(prefix.length)));
      if (Array.isArray(part) && part.length === 4 && part[1] === ref.nativeId && part[2] === "summary")
        return "summary";
    } catch { return undefined; }
    return undefined;
  }
  if (item.workerReasoning === "thinking" ||
      ref?.driver === "claudeAgent" && /:thinking:\d+$/u.test(ref.nativeId)) return "thinking";
  return undefined;
}

export function isWorkerProgressItem(row: {
  visibility: "local" | "inherited" | "synthetic";
  item: {
    type: OrchestrationV2TurnItem["type"];
    toolName?: string | null;
    privateNotice?: boolean;
    projectUpdate?: string;
  } & WorkerItemIdentity;
}): boolean {
  if (row.item.type === "assistant_message") {
    const ref = row.item.nativeItemRef;
    // Claude's legacy pre-tool heuristic can promote a thinking block to an assistant row.
    return !(ref?.driver === "claudeAgent" && /:thinking:\d+$/u.test(ref.nativeId));
  }
  if (row.item.type === "user_message") return true;
  if (row.visibility !== "local") return false;
  if (row.item.type === "reasoning") return reasoningSource(row.item) !== undefined;
  if (row.item.type === "notification" && (row.item.privateNotice ||
      row.item.projectUpdate === "coordination" || row.item.projectUpdate === "note")) return false;
  if (!activityTypes.has(row.item.type)) return false;
  if (row.item.type !== "dynamic_tool") return true;
  const name = row.item.toolName?.split(/__|[./]/u).at(-1)?.toLowerCase() ?? "";
  return !/^(?:(?:worker_)?t3_(?:thread_|queue|context)|tot_(?:message_tot|requests|project_workers|worker_control|report)|delegate_task$|task_(?:status|cancel)$)/u.test(name);
}

type WorkerContext = {
  preview?: string;
  detail?: string;
  inputHidden?: true;
  command?: true;
  thought?: ReasoningSource;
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

const eventTitles = {
  approval_request: "Approval request", user_input_request: "Question", checkpoint: "Checkpoint",
  run_interrupt_request: "Stop requested", run_interrupt_result: "Stop result", system_notice: "System notice",
  notification: "Notification", compaction: "Context compacted", handoff: "Handoff",
  fork: "Thread forked", thread_created: "Thread created", secret_request: "Secret requested",
} as const;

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
        ...commandContext(command),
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
    case "web_search": {
      const sites = webResultSites(item);
      return describe("Web search", {
        ...(sites[0] ? { preview: sites[0].slice(0, 200) } : {}),
        ...(item.results?.length ? { detail: `${item.results.length} results reported` } : {}),
      });
    }
    case "reasoning": {
      const source = reasoningSource(item);
      if (!source) return null;
      const preview = workerActivityText(item.text, 130).text.split("\n", 1)[0]!.trim();
      return describe(source === "summary" ? "Reasoning summary" : "Thinking",
        { thought: source, ...(preview ? { preview } : {}) });
    }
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
          ...commandContext(command), ...(outcome ? { outcome } : {}),
        });
      }
      const args = item.input;
      const preview = ["Read", "Edit", "Write", "Glob", "Grep"].includes(name) &&
        typeof args === "object" && args !== null
        ? workerFileName("file_path" in args ? args.file_path : "path" in args ? args.path : undefined)
        : undefined;
      const toolName = safeToolName(name);
      return describe(knownTools.get(name) ?? "Tool call", {
        ...(toolName ? { detail: toolName } : {}),
        ...(preview ? { preview } : {}), ...(outcome ? { outcome } : {}),
      });
    }
    default: return item.type in eventTitles ? describe(eventTitles[item.type as keyof typeof eventTitles]) : null;
  }
}

function commandContext(command: ReturnType<typeof workerCommand>): WorkerContext {
  return {
    command: true,
    ...(command.preview ? { preview: command.preview } : {}),
    ...(!command.preview || command.inputHidden ? { inputHidden: true as const } : {}),
  };
}

function safeToolName(name: string) {
  return /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/u.test(name) && !/secret|credential|token|password|api[_-]?key/iu.test(name)
    ? name : undefined;
}

function webResultSites(item: Extract<OrchestrationV2TurnItem, { type: "web_search" }>) {
  return [...new Set((item.results ?? []).slice(0, 20).flatMap((result) => {
    try {
      const url = new URL(result.url ?? "");
      return url.protocol === "https:" || url.protocol === "http:" ? [url.origin] : [];
    } catch { return []; }
  }))];
}

export function workerProgressDetail(item: OrchestrationV2TurnItem) {
  const display = (label: string, value: string, tail = false) => ({
    label, state: "visible" as const, ...workerActivityText(value, undefined, tail),
  });
  switch (item.type) {
    case "command_execution": {
      const { outputAllowed } = workerCommand(item.input);
      const label = "Output";
      if (!outputAllowed || item.outputOmitted) return { label, state: "hidden" as const };
      if (item.status === "running") return {
        label, state: "waiting" as const, live: true as const,
        ...(item.output ? workerActivityText(item.output, undefined, true) : {}),
      };
      if (item.output === undefined) return { label, state: "unavailable" as const };
      return item.output ? display(label, item.output, true) : { label, state: "empty" as const };
    }
    case "reasoning": return reasoningSource(item) ? display("Provider text", item.text) : undefined;
    case "error": return display("Error", item.failure.message);
    case "web_search": {
      const sites = webResultSites(item);
      return sites.length ? display("Result sites", sites.join("\n")) : undefined;
    }
    case "file_search":
    case "file_change": {
      const paths = item.type === "file_search" ? item.results?.slice(0, 20).map(({ fileName }) => fileName)
        : item.changes?.length ? item.changes.slice(0, 20).map(({ path }) => path) : [item.fileName];
      const files = [...new Set((paths ?? []).flatMap((path) => workerFileName(path) ?? []))];
      const count = item.type === "file_search" ? item.results?.length : item.changes?.length;
      if (files.length) return { ...display("Recorded files", files.join("\n")), truncated: (count ?? 0) > files.length };
      return paths?.length ? { label: "File paths", state: "hidden" as const } : undefined;
    }
    case "proposed_plan": return display("Proposed plan", item.markdown);
    case "todo_list": return display("Plan steps", item.steps.slice(0, 50)
      .map((step) => `[${step.status}] ${step.text}`).join("\n"));
    case "dynamic_tool": {
      const output = item.output;
      if (!item.outputOmitted && typeof output === "object" && output !== null &&
          "status" in output && (output.status === "completed" || output.status === "failed" || output.status === "cancelled")) {
        return display("Reported result", output.status);
      }
      return item.input != null || item.output != null || item.outputOmitted
        ? { label: "Tool payload", state: "hidden" as const } : undefined;
    }
    default: return undefined;
  }
}
