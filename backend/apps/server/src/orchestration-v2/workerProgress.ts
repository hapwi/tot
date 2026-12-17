import type { OrchestrationV2TurnItem, OrchestratorMcpThreadTimelineItem } from "@t3tools/contracts";
import {
  WORKER_DETAIL_LIMIT,
  WORKER_INPUT_LIMIT,
  workerActivityText,
} from "../../../../packages/shared/src/workerActivityText.ts";
import {
  isSensitivePath,
  workerCommand,
  workerDisplayPath,
  workerFileName,
} from "./workerCommand.ts";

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
  item: { type: OrchestrationV2TurnItem["type"]; createdBy?: string | null | undefined };
}): boolean {
  return item.type === "assistant_message" || (item.type === "user_message" && item.createdBy !== "system");
}

type ReasoningSource = "summary" | "thinking";
type WorkerItemIdentity = {
  id?: string | undefined;
  workerReasoning?: ReasoningSource | undefined;
  nativeItemRef?: Pick<NonNullable<OrchestrationV2TurnItem["nativeItemRef"]>, "driver" | "nativeId"> | null | undefined;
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
  if (item.workerReasoning === "thinking") return "thinking";
  const nativeId = typeof ref?.nativeId === "string" ? ref.nativeId : "";
  if (ref?.driver === "claudeAgent" && /:thinking:\d+$/u.test(nativeId)) return "thinking";
  if (ref && ref.driver !== "codex" && /:reasoning:\d+$/u.test(nativeId)) return "thinking";
  return undefined;
}

function normalizedToolName(toolName: string | null | undefined): string {
  return (toolName ?? "")
    .trim()
    .replace(/^Run\s+/u, "")
    .replace(/^(?:default_api:|(?:mcp__)?tot(?:__|\.)|mcp_tot_)/u, "");
}

export function isWorkerProgressItem(row: {
  visibility: "local" | "inherited" | "synthetic";
  item: {
    type: OrchestrationV2TurnItem["type"];
    toolName?: string | null | undefined;
    privateNotice?: boolean | undefined;
    projectUpdate?: string | undefined;
  } & WorkerItemIdentity;
}): boolean {
  if (row.item.type === "assistant_message") {
    const ref = row.item.nativeItemRef;
    // Claude's legacy pre-tool heuristic can promote a thinking block to an assistant row.
    return !(ref?.driver === "claudeAgent" && typeof ref.nativeId === "string" && /:thinking:\d+$/u.test(ref.nativeId));
  }
  if (row.item.type === "user_message") return true;
  if (row.visibility !== "local") return false;
  if (row.item.type === "reasoning") return reasoningSource(row.item) !== undefined;
  if (row.item.type === "notification" && (row.item.privateNotice ||
      row.item.projectUpdate === "coordination" || row.item.projectUpdate === "note")) return false;
  if (!activityTypes.has(row.item.type)) return false;
  if (row.item.type !== "dynamic_tool") return true;
  const name = normalizedToolName(row.item.toolName).split(/__|[./]/u).at(-1)?.toLowerCase() ?? "";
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
  const files = [...new Set(values.slice(0, 8).flatMap((value) => workerDisplayPath(value) ?? workerFileName(value) ?? []))];
  return files.length ? files.slice(0, 3).join(", ") : undefined;
}

function firstLinePreview(value: string | null | undefined, limit = 180): string | undefined {
  if (!value) return undefined;
  const sanitized = workerActivityText(value, limit * 2).text;
  const first = sanitized.split("\n").map((line) => line.trim()).find(Boolean);
  if (!first) return undefined;
  return first.length <= limit ? first : `${first.slice(0, limit - 1)}…`;
}

const eventTitles = {
  approval_request: "Approval request", user_input_request: "Question", checkpoint: "Checkpoint",
  run_interrupt_request: "Stop requested", run_interrupt_result: "Stop result", system_notice: "System notice",
  notification: "Notification", compaction: "Context compacted", handoff: "Handoff",
  fork: "Thread forked", thread_created: "Thread created", secret_request: "Secret requested",
} as const;

const knownTools = new Map([
  ["Read", "File read"], ["read_file", "File read"], ["view_file", "File read"],
  ["Glob", "File search"], ["Grep", "File search"], ["grep_search", "File search"],
  ["find_by_name", "File search"], ["list_dir", "File search"],
  ["Edit", "File edit"], ["Write", "File edit"], ["apply_patch", "File edit"],
  ["edit_file", "File edit"], ["write_file", "File edit"],
  ["replace_file_content", "File edit"], ["multi_replace_file_content", "File edit"],
  ["WebSearch", "Web search"], ["search_web", "Web search"],
  ["WebFetch", "Fetch web page"], ["read_url_content", "Fetch web page"],
  ["functions.exec", "Run tools"],
  ["tot_browser_open", "Open browser"], ["tot_browser_act", "Use browser"],
  ["tot_browser_snapshot", "Inspect browser"], ["tot_browser_screenshot", "Capture browser"],
]);

const shellToolNames = new Set([
  "Bash", "shell", "exec_command", "functions.exec_command", "run_command",
]);

const readToolNames = new Set(["Read", "read_file", "view_file"]);
const pathToolNames = new Set([
  "Read", "read_file", "view_file", "Edit", "edit_file", "Write", "write_file",
  "apply_patch", "replace_file_content", "multi_replace_file_content",
  "Glob", "Grep", "grep_search", "find_by_name", "list_dir",
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>) : undefined;
}

function firstStringField(record: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function toolPathValue(input: unknown): string | undefined {
  return firstStringField(asRecord(input), [
    "file_path", "filePath", "Path", "path", "TargetFile", "AbsolutePath", "SearchPath", "DirectoryPath",
  ]);
}

function toolPreview(name: string, input: unknown, itemTitle: string | null | undefined): string | undefined {
  const args = asRecord(input);
  const rawPath = toolPathValue(args);
  if (pathToolNames.has(name)) {
    const displayPath = workerDisplayPath(rawPath) ?? workerFileName(rawPath);
    const pattern = firstStringField(args, ["pattern", "Query", "query", "Pattern"]);
    if (pattern && displayPath) return firstLinePreview(`${pattern} in ${displayPath}`, 180);
    if (pattern) return firstLinePreview(pattern, 180);
    if (displayPath) {
      const start = args?.StartLine ?? args?.offset;
      const end = args?.EndLine;
      if (typeof start === "number" && typeof end === "number") return `${displayPath}:${start}-${end}`;
      return displayPath;
    }
  }
  const summary = firstStringField(args, ["toolSummary", "summary", "query", "Query", "pattern", "Pattern", "url", "Url", "title"]);
  if (summary) return firstLinePreview(summary, 180);
  if (rawPath) return workerDisplayPath(rawPath) ?? workerFileName(rawPath);
  if (itemTitle && itemTitle.trim() && itemTitle.trim() !== name) {
    const cleaned = itemTitle.trim();
    if (!isSensitivePath(cleaned)) return firstLinePreview(cleaned, 180);
  }
  return undefined;
}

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
      const pattern = item.pattern ? firstLinePreview(item.pattern, 160) : undefined;
      const files = item.results ? safeFiles(item.results.slice(0, 8).map(({ fileName }) => fileName)) : undefined;
      const preview = pattern ?? files;
      const detail = item.results?.length ? `${item.results.length} results` : undefined;
      return describe("File search", {
        ...(preview ? { preview } : {}), ...(detail ? { detail } : {}),
        ...(item.status === "completed" && item.results?.length === 0 ? { outcome: "no_matches" } : {}),
      });
    }
    case "web_search": {
      const query = item.patterns?.length ? firstLinePreview(item.patterns[0], 180) : undefined;
      const sites = webResultSites(item);
      const preview = query ?? sites[0]?.slice(0, 200);
      return describe("Web search", {
        ...(preview ? { preview } : {}),
        ...(item.results?.length ? { detail: `${item.results.length} results` } : {}),
      });
    }
    case "reasoning": {
      const source = reasoningSource(item);
      if (!source) return null;
      const preview = firstLinePreview(item.text, 180);
      return describe(source === "summary" ? "Reasoning summary" : "Thinking",
        { thought: source, ...(preview ? { preview } : {}) });
    }
    case "subagent": {
      const preview = firstLinePreview(item.progress ?? item.prompt ?? item.title, 180);
      return describe("Subagent", preview ? { preview } : undefined);
    }
    case "todo_list": {
      const running = item.steps.find((step) => step.status === "running");
      const done = item.steps.filter((step) => step.status === "completed").length;
      const preview = running ? firstLinePreview(running.text, 160) : firstLinePreview(item.explanation, 160);
      const detail = item.steps.length ? `${done}/${item.steps.length} steps` : undefined;
      return describe("Plan update", { ...(preview ? { preview } : {}), ...(detail ? { detail } : {}) });
    }
    case "proposed_plan": {
      const preview = firstLinePreview(item.markdown, 180);
      return describe("Plan update", preview ? { preview } : undefined);
    }
    case "error": {
      if (!item.retry) {
        const preview = firstLinePreview(item.failure.message, 180);
        return describe("Provider error", preview ? { preview } : undefined);
      }
      const { attempt, maxAttempts } = item.retry;
      return describe("Provider retry", {
        detail: maxAttempts === null ? `Attempt ${attempt}` : `Attempt ${attempt} of ${maxAttempts}`,
        ...(item.status === "completed" ? { outcome: "recovered" } : {}),
      });
    }
    case "dynamic_tool": {
      const name = normalizedToolName(item.toolName);
      const outcome = item.toolNonExecutionKind === "declined" ? "declined" : undefined;
      if (shellToolNames.has(name)) {
        const command = workerCommand(item.input);
        return describe(command.title, {
          ...commandContext(command), ...(outcome ? { outcome } : {}),
        });
      }
      const preview = toolPreview(name, item.input, item.title);
      const toolName = safeToolName(name);
      return describe(knownTools.get(name) ?? "Tool call", {
        ...(toolName ? { detail: toolName } : {}),
        ...(preview ? { preview } : {}), ...(outcome ? { outcome } : {}),
      });
    }
    case "user_input_request": {
      const preview = firstLinePreview(item.questions[0]?.question, 180);
      return describe("Question", preview ? { preview } : undefined);
    }
    case "approval_request": {
      const preview = firstLinePreview(item.prompt ?? item.requestKind, 180);
      return describe("Approval request", preview ? { preview } : undefined);
    }
    case "notification": {
      const preview = firstLinePreview(item.summary, 180);
      return describe("Notification", preview ? { preview } : undefined);
    }
    case "system_notice": {
      const preview = firstLinePreview(item.message, 180);
      return describe("System notice", preview ? { preview } : undefined);
    }
    case "compaction": {
      const preview = firstLinePreview(item.summary, 180);
      return describe("Context compacted", preview ? { preview } : undefined);
    }
    case "secret_request": {
      const label = firstLinePreview(item.label, 120);
      return describe("Secret requested", label ? { preview: label } : undefined);
    }
    default: return item.type in eventTitles ? describe(eventTitles[item.type as keyof typeof eventTitles]) : null;
  }
}

function commandContext(command: ReturnType<typeof workerCommand>): WorkerContext {
  return {
    command: true,
    ...(command.preview ? { preview: command.preview } : {}),
    ...(command.inputHidden ? { inputHidden: true as const } : {}),
  };
}

function safeToolName(name: string) {
  const cleaned = name.trim().replace(/\s+/gu, " ");
  return /^[A-Za-z][A-Za-z0-9_.: -]{0,95}$/u.test(cleaned) && !/secret|credential|token|password|api[_-]?key/iu.test(cleaned)
    ? cleaned : undefined;
}

function webResultSites(item: Extract<OrchestrationV2TurnItem, { type: "web_search" }>) {
  return [...new Set((item.results ?? []).slice(0, 20).flatMap((result) => {
    try {
      const url = new URL(result.url ?? "");
      return url.protocol === "https:" || url.protocol === "http:" ? [url.origin] : [];
    } catch { return []; }
  }))];
}

function formatStructuredPayload(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  const record = asRecord(value);
  if (record && Object.keys(record).length === 0) return undefined;
  if (record && Array.isArray(record.content)) {
    const blocks = record.content
      .map((entry) => {
        const block = asRecord(entry);
        return typeof block?.text === "string" ? block.text : undefined;
      })
      .filter((text): text is string => Boolean(text));
    if (blocks.length > 0 && blocks.length === record.content.length) return blocks.join("\n");
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function inputFields(label: string, value: string | undefined) {
  if (!value?.trim()) return {};
  const sanitized = workerActivityText(value, WORKER_INPUT_LIMIT);
  if (!sanitized.text) return {};
  return {
    inputLabel: label,
    input: sanitized.text,
    ...(sanitized.truncated ? { inputTruncated: true } : {}),
    ...(sanitized.redacted ? { inputRedacted: true } : {}),
  };
}

export function workerProgressDetail(item: OrchestrationV2TurnItem): OrchestratorMcpThreadTimelineItem["workerDetail"] {
  const display = (label: string, value: string, tail = false, extra: Record<string, unknown> = {}) => ({
    label, state: "visible" as const, ...extra, ...workerActivityText(value, WORKER_DETAIL_LIMIT, tail),
  });
  switch (item.type) {
    case "command_execution": {
      const command = workerCommand(item.input);
      const input = command.fullCommand
        ? {
            inputLabel: "Command",
            input: command.fullCommand,
            ...(command.inputTruncated ? { inputTruncated: true } : {}),
            ...(command.inputRedacted ? { inputRedacted: true } : {}),
          }
        : {};
      const label = "Output";
      if (!command.outputAllowed || item.outputOmitted) return { label, state: "hidden" as const, ...input };
      if (item.status === "running") return {
        label, state: "waiting" as const, live: true as const, ...input,
        ...(item.output ? workerActivityText(item.output, WORKER_DETAIL_LIMIT, true) : {}),
      };
      if (item.output === undefined) return { label, state: "unavailable" as const, ...input };
      return item.output ? display(label, item.output, true, input) : { label, state: "empty" as const, ...input };
    }
    case "reasoning": {
      const source = reasoningSource(item);
      return source ? display(source === "summary" ? "Reasoning summary" : "Thinking", item.text) : undefined;
    }
    case "error": return display("Error", item.failure.message);
    case "web_search": {
      const query = item.patterns?.length ? inputFields("Query", item.patterns.join("\n")) : {};
      const lines = (item.results ?? []).slice(0, 20).flatMap((result) => {
        const parts: string[] = [];
        if (result.title?.trim()) parts.push(result.title.trim());
        if (result.url?.trim()) parts.push(result.url.trim());
        if (result.snippet?.trim()) parts.push(result.snippet.trim());
        return parts.length ? [parts.join("\n")] : [];
      });
      if (lines.length) return display("Results", lines.join("\n\n"), false, query);
      return item.results?.length === 0 ? { label: "Results", state: "empty" as const, ...query }
        : Object.keys(query).length ? { label: "Results", state: "unavailable" as const, ...query } : undefined;
    }
    case "file_search": {
      const pattern = item.pattern ? inputFields("Pattern", item.pattern) : {};
      const results = item.results ?? [];
      const sensitive = results.some(({ fileName }) => isSensitivePath(fileName));
      const lines = results.slice(0, 40).flatMap((result) => {
        const path = workerDisplayPath(result.fileName) ?? workerFileName(result.fileName);
        if (!path) return [];
        const preview = result.preview?.trim();
        return [preview ? `${path}\n${preview}` : path];
      });
      if (lines.length) {
        return { ...display("Matches", lines.join("\n\n"), false, pattern), truncated: results.length > lines.length };
      }
      if (sensitive) return { label: "Matches", state: "hidden" as const, ...pattern };
      if (item.status === "completed" && results.length === 0) return { label: "Matches", state: "empty" as const, ...pattern };
      return Object.keys(pattern).length ? { label: "Matches", state: "unavailable" as const, ...pattern } : undefined;
    }
    case "file_change": {
      if (isSensitivePath(item.fileName) || item.changes?.some(({ path, oldPath }) =>
        isSensitivePath(path) || isSensitivePath(oldPath),
      )) {
        return { label: "Diff", state: "hidden" as const };
      }
      const rawPaths = item.changes?.length ? item.changes.slice(0, 20).map(({ path }) => path) : [item.fileName];
      const files = [...new Set(rawPaths.flatMap((path) => workerDisplayPath(path) ?? workerFileName(path) ?? []))];
      const diff = item.diffStr?.trim() || item.newStr?.trim();
      if (diff) {
        return display("Diff", diff, false, files.length ? inputFields("Files", files.join("\n")) : {});
      }
      const count = item.changes?.length;
      if (files.length) return { ...display("Files", files.join("\n")), truncated: (count ?? 0) > files.length };
      return rawPaths.length ? { label: "File paths", state: "hidden" as const } : undefined;
    }
    case "proposed_plan": return display("Proposed plan", item.markdown);
    case "todo_list": {
      const lines = [
        ...(item.explanation ? [item.explanation] : []),
        ...item.steps.slice(0, 50).map((step) => `[${step.status}] ${step.text}`),
      ];
      return lines.length ? display("Plan steps", lines.join("\n")) : undefined;
    }
    case "subagent": {
      const prompt = inputFields("Prompt", item.prompt);
      const body = item.result ?? item.progress;
      if (body) return display(item.result ? "Result" : "Progress", body, false, prompt);
      return Object.keys(prompt).length ? { label: "Progress", state: item.status === "running" ? "waiting" as const : "unavailable" as const, ...prompt } : undefined;
    }
    case "user_input_request": {
      const text = item.questions.map((q) => [q.question, ...q.options.map((o) => `• ${o.label}`)].join("\n")).join("\n\n");
      return text ? display("Questions", text) : undefined;
    }
    case "approval_request": {
      const text = item.prompt ?? item.requestKind;
      return text ? display("Approval request", text) : undefined;
    }
    case "notification": {
      const text = [item.summary, item.detail].filter(Boolean).join("\n\n");
      return text ? display("Notification", text) : undefined;
    }
    case "system_notice":
    case "run_interrupt_request":
    case "run_interrupt_result":
      return item.message ? display("Notice", item.message) : undefined;
    case "compaction":
      return item.summary ? display("Summary", item.summary) : undefined;
    case "handoff":
      return display("Handoff", item.summary ?? `${item.strategy} handoff to ${item.toProviderInstanceId}`);
    case "fork":
      return display("Fork", `Forked to thread ${item.targetThreadId}.`);
    case "thread_created":
      return display("Thread", `Created thread ${item.targetThreadId} with ${item.targetProviderInstanceId} (${item.targetModel}).`);
    case "secret_request":
      return display("Secret request", `Requested ${item.label} (${item.secretStatus}).`);
    case "checkpoint": {
      const files = [...new Set(item.files.slice(0, 30).flatMap((file) => workerDisplayPath(file) ?? workerFileName(file) ?? []))];
      return files.length ? display("Checkpoint files", files.join("\n")) : undefined;
    }
    case "dynamic_tool": {
      const name = normalizedToolName(item.toolName);
      if (shellToolNames.has(name)) {
        const command = workerCommand(item.input);
        const input = command.fullCommand
          ? {
              inputLabel: "Command",
              input: command.fullCommand,
              ...(command.inputTruncated ? { inputTruncated: true } : {}),
              ...(command.inputRedacted ? { inputRedacted: true } : {}),
            }
          : {};
        if (!command.outputAllowed || item.outputOmitted) return { label: "Output", state: "hidden" as const, ...input };
        const outputText = formatStructuredPayload(item.output);
        if (item.status === "running") return {
          label: "Output", state: "waiting" as const, ...input,
          ...(outputText ? workerActivityText(outputText, WORKER_DETAIL_LIMIT, true) : {}),
        };
        if (outputText === undefined) return { label: "Output", state: "unavailable" as const, ...input };
        return outputText ? display("Output", outputText, true, input) : { label: "Output", state: "empty" as const, ...input };
      }
      const targetPath = toolPathValue(item.input);
      const sensitiveFileRead = readToolNames.has(name) && isSensitivePath(targetPath);
      const inputText = sensitiveFileRead ? undefined : formatStructuredPayload(item.input);
      const input = inputFields("Input", inputText);
      if (sensitiveFileRead || item.outputOmitted) {
        return { label: "Output", state: "hidden" as const, ...input };
      }
      const outputText = formatStructuredPayload(item.output);
      if (item.status === "running") {
        return {
          label: "Output", state: "waiting" as const, ...input,
          ...(outputText ? workerActivityText(outputText, WORKER_DETAIL_LIMIT) : {}),
        };
      }
      if (outputText === undefined) {
        return Object.keys(input).length ? { label: "Output", state: "unavailable" as const, ...input } : undefined;
      }
      return outputText
        ? display("Output", outputText, false, input)
        : { label: "Output", state: "empty" as const, ...input };
    }
    default: return undefined;
  }
}
