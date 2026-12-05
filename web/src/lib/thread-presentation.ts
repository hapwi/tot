import type { Activity, ChatMessage, ThreadItem, VisualArtifact } from "./api";

export const messageHasContent = (message: ChatMessage) =>
  Boolean(message.text?.trim() || message.photos?.length || message.artifacts?.length);

type ResponseTimelineEntry =
  | { kind: "message"; message: ChatMessage }
  | { kind: "activity"; activity: Activity };
export function responseTimeline(
  messages: ChatMessage[],
  activity: Activity[],
): ResponseTimelineEntry[] {
  const entries: ResponseTimelineEntry[] = [
    ...messages.map((message) => ({ kind: "message" as const, message })),
    ...activity.map((item) => ({ kind: "activity" as const, activity: item })),
  ];
  const at = (entry: ResponseTimelineEntry) =>
    Date.parse(
      (entry.kind === "message" ? entry.message.created_at : entry.activity.createdAt) ?? "",
    ) || 0;
  return entries.sort((a, b) => at(a) - at(b));
}

// A Tot request's durable user-message ID is its work ID. Never infer replies from adjacency.
export const replyTarget = (messages: ChatMessage[], workId?: string) =>
  workId
    ? messages.find(
        (message) => message.role === "user" && message.id === workId && messageHasContent(message),
      )
    : undefined;

// Dedicated T3 html-render entries stay outside prose bubbles without losing
// their source order or the owning request's stable response group.
export function responseSegments(messages: ChatMessage[]) {
  const segments: (
    | { kind: "prose"; key: string; updates: ChatMessage[] }
    | { kind: "visual"; key: string; message: ChatMessage }
  )[] = [];
  for (const message of messages) {
    if (message.text.trim() || message.photos?.length) {
      const last = segments.at(-1);
      if (last?.kind === "prose") last.updates.push(message);
      else segments.push({ kind: "prose", key: `prose:${message.id}`, updates: [message] });
    }
    if (message.artifacts?.length)
      segments.push({ kind: "visual", key: `visual:${message.id}`, message });
  }
  return segments;
}

// T3 MessagesTimeline.logic deriveMessagesTimelineRows work groups, adapted to the
// supported MCP activity projection (MIT, 13aa882c22d584de5388dfce3b3ca413387ba059).
export const activityRunning = (item: ThreadItem) =>
  /^(running|in_progress|inProgress|started|streaming|pending)$/.test(item.status ?? "");
export const activityFailed = (item: ThreadItem) => /error|fail/.test(item.status ?? "");
const standalone = (item: ThreadItem) =>
  activityFailed(item) ||
  ["notification", "system_notice", "context_compaction"].includes(item.type ?? "");

const isMessage = (item: ThreadItem) =>
  item.type === "user_message" ||
  item.type === "assistant_message" ||
  item.createdBy === "user" ||
  (!item.type && item.createdBy === "assistant");
export const isTaskUpdate = (item: ThreadItem) =>
  item.type === "user_message" && item.createdBy === "agent" && item.creationSource === "mcp";

export function commandSummary(value: string) {
  const first = value
    .trim()
    .split("\n")[0]
    .replace(/^\$\s*/, "");
  const shell = /^(?:\/\S*\/)?(?:zsh|bash|sh)\s+-\S*c\s+['"]?(.*)$/.exec(first);
  const command = shell ? shell[1].replace(/['"]$/, "") : first;
  if (/^(?:cat|sed|head|tail)\s/.test(command))
    return `Read ${command.match(/[^\s'";]+\.[a-zA-Z0-9]+(?=['"]?$)/)?.[0] ?? "file"}`;
  if (/^(?:rg|grep|find)\s/.test(command)) return "Search the project";
  if (/^git\s+status/.test(command)) return "Check working tree";
  if (/^git\s+diff/.test(command)) return "Inspect changes";
  if (/^(?:ls|stat|file|readlink)\s/.test(command)) return "Inspect project files";
  if (/^(?:for|while|if)\s/.test(command)) return "Run shell script";
  if (/(?:^|\s)(?:--test|test:|test\s)/.test(command)) return "Run focused checks";
  if (/^(?:python3?|node)\b/.test(command)) return `Run ${command.split(/\s/)[0]} script`;
  return command.length > 100 ? `${command.slice(0, 97)}…` : command || "Run command";
}
export type AgentRow =
  | { key: string; kind: "message"; item: ThreadItem }
  | { key: string; kind: "activity"; items: ThreadItem[] }
  | { key: string; kind: "visual"; artifact: VisualArtifact };
export function agentRows(items: ThreadItem[], artifacts: VisualArtifact[] = []): AgentRow[] {
  const rows: AgentRow[] = [];
  const artifactByItem = new Map<string | undefined, VisualArtifact>();
  for (const artifact of artifacts)
    if (!artifactByItem.has(artifact.itemId)) artifactByItem.set(artifact.itemId, artifact);
  for (const item of items) {
    if (item.type === "reasoning") continue;
    const key = item.itemId ?? `position:${item.position}`;
    const artifact = artifactByItem.get(item.itemId);
    if (artifact) rows.push({ key, kind: "visual", artifact });
    else if (isMessage(item)) rows.push({ key, kind: "message", item });
    else {
      const last = rows.at(-1);
      if (
        last?.kind === "activity" &&
        !standalone(item) &&
        !standalone(last.items.at(-1)!) &&
        last.items[0].runId === item.runId
      )
        last.items.push(item);
      else rows.push({ key: `activity:${key}`, kind: "activity", items: [item] });
    }
  }
  return rows;
}

export function activitySummary(items: ThreadItem[]) {
  const live = items.filter(activityRunning).at(-1);
  if (live) return activityLabel(live);
  if (items.length === 1) return activityLabel(items[0]);
  const counts = new Map<string, number>();
  for (const item of items) {
    const kind =
      item.type === "command_execution"
        ? "command"
        : item.type === "file_change"
          ? "edit"
          : item.type === "reasoning"
            ? "thought"
            : "tool call";
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts]
    .map(([kind, count]) => `${count} ${kind}${count === 1 ? "" : "s"}`)
    .join(" · ");
}

export function activityLabel(item: ThreadItem) {
  const text = item.text?.trim() ?? "";
  if (item.type === "command_execution") return commandSummary(text);
  if (item.type === "file_change") return `Edit ${text.split("\n")[0] || "file"}`;
  if (item.type === "reasoning") return "Thinking";
  if (item.type === "assistant_message" && item.projectActivityOnly) return "Coordination reply";
  if (item.type === "dynamic_tool") {
    try {
      const tool = JSON.parse(text);
      const name = tool.toolName?.split(/__|\./).at(-1);
      let input = tool.input;
      if (typeof input === "string") {
        try {
          input = JSON.parse(input);
        } catch {}
      }
      const detail = input?.cmd ?? input?.command ?? input?.path ?? input?.query ?? input?.title;
      if (input?.cmd || input?.command) return commandSummary(input.cmd ?? input.command);
      return (
        [name?.replaceAll("_", " "), typeof detail === "string" ? detail.split("\n")[0] : null]
          .filter(Boolean)
          .join(" · ") || "Use tool"
      );
    } catch {
      // Truncated tool output still retains its leading tool name.
      return (
        /"toolName"\s*:\s*"([^"]+)"/.exec(text)?.[1]?.split("__").at(-1)?.replaceAll("_", " ") ??
        "Use tool"
      );
    }
  }
  return item.title || (item.type ?? "Activity").replaceAll("_", " ");
}
