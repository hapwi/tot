import { providerRecovery } from "@/lib/chat/provider-recovery";
import { useCallback, useEffect, useState } from "react";
import { ChevronRightIcon, CircleCheckIcon, CircleDotIcon } from "@/components/icons";
import type { Projection, TurnItem } from "@/lib/chat/projection";
import { Markdown } from "@/components/markdown";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useDirectChat, useDirectChatSelector } from "./chat-context";
import { useStoreSelector } from "@/state/selectors";
import { arrayElementsEqual } from "@/state/share";
import { ProjectFavicon } from "@/components/agent-task";
import { projectActivityGroups, projectActivityLabel } from "@/lib/chat/project-activity";
import type { Agent, Project, Work } from "@/lib/api";

const NO_PROJECTS: Project[] = [];
const NO_AGENTS: Agent[] = [];
const NO_WORKS: Work[] = [];

type Row = Projection["visibleTurnItems"][number];
const RUNNING = ["running", "pending", "waiting"];

export function activityLabel(item: TurnItem): string {
  if (item.type === "error") {
    if (item.retry && item.status === "running")
      return `${providerRecovery(item.failure, true)?.title ?? "Reconnecting"}${item.retry.maxAttempts ? ` ${item.retry.attempt}/${item.retry.maxAttempts}` : ""}…`;
    return providerRecovery(item.failure, false)?.title ?? item.failure.message;
  }
  const title = item.title?.trim();
  if (title) return title;
  const running = RUNNING.includes(item.status);
  switch (item.type) {
    case "command_execution":
      return running ? "Running command" : "Ran command";
    case "reasoning":
      return "Thinking";
    case "file_change":
      return running
        ? "Editing files"
        : item.changes && item.changes.length > 1
          ? `Changed ${item.changes.length} files`
          : `Changed ${item.fileName}`;
    case "file_search":
      return `${running ? "Searching" : "Searched"} ${item.pattern || "files"}`;
    case "web_search":
      return item.patterns?.length ? `Searched ${item.patterns.join(", ")}` : "Searched the web";
    case "dynamic_tool":
      return item.toolName ?? "Tool call";
    case "approval_request":
      return "Approval requested";
    case "user_input_request":
      return item.questionAnswer ? "Answered questions" : "Input requested";
    case "subagent":
      return "Subagent";
    default:
      return item.type.replaceAll("_", " ");
  }
}

function failed(item: TurnItem) {
  return (
    item.status === "failed" ||
    (item.type === "error" && !item.retry) ||
    (item.type === "command_execution" &&
      (item.outputIndicatesFailure === true || (item.exitCode ?? 0) !== 0))
  );
}

function statusText(item: TurnItem) {
  if (failed(item)) return "failed";
  if (item.status === "cancelled" || item.status === "interrupted") return "stopped";
  return "";
}

function summary(rows: Row[]) {
  const count = { command: 0, file: 0, search: 0, tool: 0, ask: 0, thought: 0, error: 0 };
  for (const { item } of rows) {
    if (item.type === "command_execution") count.command++;
    else if (item.type === "file_change") count.file += Math.max(item.changes?.length ?? 0, 1);
    else if (item.type === "file_search" || item.type === "web_search") count.search++;
    else if (item.type === "dynamic_tool" || item.type === "subagent") count.tool++;
    else if (item.type === "approval_request" || item.type === "user_input_request") count.ask++;
    else if (item.type === "error" && failed(item)) count.error++;
    else count.thought++;
  }
  const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const parts = [
    count.command && `ran ${plural(count.command, "command")}`,
    count.file && `changed ${plural(count.file, "file")}`,
    count.search && `searched ${count.search > 1 ? `${count.search} times` : "once"}`,
    count.tool && `used ${plural(count.tool, "tool")}`,
    count.ask && (count.ask === 1 ? "asked for input" : `asked ${count.ask} times`),
    count.error && plural(count.error, "error"),
  ].filter(Boolean);
  if (!parts.length) return "Thought";
  const text = parts.join(", ");
  return text[0]!.toUpperCase() + text.slice(1);
}

const format = (value: unknown) =>
  typeof value === "string" ? value : value == null ? "" : JSON.stringify(value, null, 2);
function Detail({ row }: { row: Row }) {
  const session = useDirectChat()!;
  const [full, setFull] = useState<TurnItem | null>(null);
  const [output, setOutput] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (row.item.type === "error") return;
    let active = true;
    void session.thread.rpc
      .request("orchestration.getTurnItem", {
        threadId: row.sourceThreadId,
        itemId: row.sourceItemId,
      })
      .then((result) => {
        if (active) setFull(result.item as TurnItem | null);
      })
      .catch(() => {
        if (active) setError("Activity details could not load.");
      });
    return () => {
      active = false;
    };
  }, [session, row.sourceThreadId, row.sourceItemId, row.item.status, row.item.type]);
  // The returned stream.cancel() unsubscribes command output.
  // react-doctor-disable-next-line react-doctor/effect-needs-cleanup
  useEffect(() => {
    if (row.item.type !== "command_execution" || !["running", "pending"].includes(row.item.status))
      return;
    const stream = session.thread.rpc.subscribe(
      "orchestration.subscribeCommandOutput",
      { threadId: row.sourceThreadId, itemId: row.sourceItemId },
      (frame) =>
        setOutput((previous) =>
          frame.kind === "replace" ? frame.text : (previous ?? "") + frame.text,
        ),
    );
    void stream.done.catch(() => setError("Live output is paused; the conversation is retained."));
    return () => stream.cancel();
  }, [session, row.sourceThreadId, row.sourceItemId, row.item.type, row.item.status]);
  const item = full ?? row.item;
  const recovery = deriveDetailRecovery(item);
  const text = deriveDetailText(item, recovery);
  const input = "input" in item ? format(item.input) : "";
  const result = deriveDetailResult(output, item);
  return (
    <div className="min-w-0 py-2 text-foreground">
      {text && <Markdown text={text} />}{" "}
      {item.type === "error" && <DetailDetails sectionState={{ recovery, item }} />}
      {input && (
        <pre className="max-h-56 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-words">
          {input}
        </pre>
      )}
      {result && (
        <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-words">
          {result}
        </pre>
      )}
      {!text && !input && !result && (
        <pre className="max-h-80 overflow-auto font-mono text-xs whitespace-pre-wrap break-words">
          {format(
            "changes" in item
              ? item.changes
              : "items" in item
                ? item.items
                : "questions" in item
                  ? item.questions
                  : (item.title ?? item.type.replaceAll("_", " ")),
          )}
        </pre>
      )}
      {error && (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {error}
        </p>
      )}
    </div>
  );
}
function Entry({ row }: { row: Row }) {
  const [open, setOpen] = useState(false);
  const { item } = row;
  const status = statusText(item);
  const command = item.type === "command_execution" ? item.input.split("\n")[0] : "";
  return (
    <details className="group" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md py-0.5 transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon className="size-3 shrink-0 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />
        <span
          className={command ? "max-w-[50%] shrink-0 truncate" : "min-w-0 [overflow-wrap:anywhere]"}
        >
          {activityLabel(item)}
        </span>
        {command && (
          <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground/70">
            {command}
          </span>
        )}
        {RUNNING.includes(item.status) ? (
          <Spinner />
        ) : (
          status && (
            <span
              className={cn(
                "shrink-0",
                status === "failed" ? "text-destructive/80" : "text-muted-foreground/70",
              )}
            >
              {status}
            </span>
          )
        )}
      </summary>
      {open && <Detail row={row} />}
    </details>
  );
}
export function ConversationNotices({ rows }: { rows: Row[] }) {
  return (
    <div className="space-y-0.5 py-2 text-xs text-muted-foreground">
      {rows.map((row) => (
        <Entry key={`${row.sourceThreadId}:${row.sourceItemId}`} row={row} />
      ))}
    </div>
  );
}

export function Activity({ rows, current = false }: { rows: Row[]; current?: boolean }) {
  const { projects, agents, works } = useStoreSelector(
    (state) => {
      const projects = state.meta?.discovery?.projects ?? NO_PROJECTS;
      let workIds: Set<string> | null = null;
      let threadIds: Set<string> | null = null;
      for (const { item } of rows) {
        const input =
          "input" in item && item.input && typeof item.input === "object"
            ? (item.input as Record<string, unknown>)
            : null;
        if (!input || typeof input.projectId === "string") continue;
        if (typeof input.workId === "string") (workIds ??= new Set()).add(input.workId);
        if (typeof input.threadId === "string") (threadIds ??= new Set()).add(input.threadId);
      }
      const works = workIds
        ? state.work.filter((work) => workIds.has(work.id) && Boolean(work.project_id))
        : NO_WORKS;
      const agents =
        threadIds && state.agents?.agents.length
          ? state.agents.agents.filter(
              (agent) => threadIds.has(agent.threadId) && Boolean(agent.projectId),
            )
          : NO_AGENTS;
      return { projects, agents, works };
    },
    (a, b) =>
      a === b ||
      (arrayElementsEqual(a.projects, b.projects) &&
        arrayElementsEqual(a.agents, b.agents) &&
        arrayElementsEqual(a.works, b.works)),
  );
  // Only public request text for these runs participates. The string snapshot stays
  // identical through assistant token updates, so settled activity does not re-render.
  const requests = useDirectChatSelector(
    useCallback(
      (state) => {
        const projection = state.projection;
        const runIds = new Set(rows.map(({ item }) => item.runId));
        return JSON.stringify(
          projection?.runs
            .filter((run) => runIds.has(run.id))
            .map((run) => ({
              runId: run.id,
              text:
                projection.messages.find(
                  (message) =>
                    message.id === run.userMessageId &&
                    message.role === "user" &&
                    message.createdBy === "user",
                )?.text ?? "",
            })) ?? [],
        );
      },
      [rows],
    ),
  );
  const groups = projectActivityGroups(rows, {
    projects,
    agents,
    works,
    requests: JSON.parse(requests),
  });
  return (
    <div className="flex flex-col gap-0.5">
      {groups.map((group, index) => (
        <ActivityGroup
          key={group.id}
          rows={group.rows}
          project={group.project}
          current={current && index === groups.length - 1}
        />
      ))}
    </div>
  );
}

function ActivityGroup({
  rows,
  project,
  current,
}: {
  rows: Row[];
  project?: Project;
  current: boolean;
}) {
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? current;
  const details = open && current ? rows.slice(-8) : rows;
  const [showAll, setShowAll] = useState(false);
  const finished = rows.length > 0 && rows.every(({ item }) => ["completed", "failed"].includes(item.status));
  return (
    <div className="py-1 text-xs text-muted-foreground">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setExpanded(!open)}
        className="flex max-w-full items-center gap-2 rounded-md py-1.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {current ? (
          <Spinner aria-hidden className="size-3.5 shrink-0 motion-reduce:animate-none" />
        ) : finished ? (
          <CircleCheckIcon aria-hidden className="size-3.5 shrink-0" />
        ) : project ? (
          <ProjectFavicon project={project} className="size-3.5" />
        ) : (
          <CircleDotIcon className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 truncate" title={summary(rows)}>
          {current ? "Working…" : projectActivityLabel(rows, project)}
        </span>
        <ChevronRightIcon
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
      </button>
      {open && (
        <div className="mt-1 ml-[0.4375rem] space-y-0.5 border-l pl-3">
          {details.length < rows.length && !showAll && (
            <button
              type="button"
              className="py-1 text-left underline underline-offset-2 hover:text-foreground"
              onClick={() => setShowAll(true)}
            >
              Show {rows.length - details.length} earlier events
            </button>
          )}
          {(showAll ? rows : details).map((row) => (
            <Entry key={`${row.sourceThreadId}:${row.sourceItemId}`} row={row} />
          ))}
        </div>
      )}
    </div>
  );
}

function deriveDetailResult(output: string | null, item: TurnItem): string {
  return output ?? ("output" in item ? format(item.output) : "");
}

function deriveDetailText(
  item: TurnItem,
  recovery: { title: string; detail: string } | null,
): string {
  return item.type === "error"
    ? (recovery?.detail ?? item.failure.message)
    : "text" in item
      ? format(item.text)
      : item.type === "proposed_plan"
        ? item.markdown
        : "";
}

function deriveDetailRecovery(item: TurnItem): { title: string; detail: string } | null {
  return item.type === "error"
    ? providerRecovery(item.failure, Boolean(item.retry && item.status === "running"))
    : null;
}

function DetailDetails({
  sectionState,
}: {
  sectionState: {
    recovery: ReturnType<typeof deriveDetailRecovery>;
    item: {
      [key: string]: unknown;
      toolNonExecutionKind?: string | null;
      toolSurface?: "browser" | "computer" | null;
      toolIcon?:
        | (
            | {
                [key: string]: unknown;
                _tag: "website";
                pageUrl: string;
                faviconUrl?: string | null;
                faviconUrlDark?: string | null;
              }
            | {
                [key: string]: unknown;
                _tag: "native-app";
                app:
                  | { [key: string]: unknown; _tag: "app-id"; appId: string }
                  | { [key: string]: unknown; _tag: "display-name"; displayName: string };
              }
            | {
                [key: string]: unknown;
                _tag: "themed-logo";
                logoUrl: string;
                logoUrlDark?: string | null;
              }
          )
        | null;
      toolSource?: {
        [key: string]: unknown;
        key: string;
        name: string;
        kind: "browser" | "computer" | "integration";
        icon?:
          | (
              | {
                  [key: string]: unknown;
                  _tag: "website";
                  pageUrl: string;
                  faviconUrl?: string | null;
                  faviconUrlDark?: string | null;
                }
              | {
                  [key: string]: unknown;
                  _tag: "native-app";
                  app:
                    | { [key: string]: unknown; _tag: "app-id"; appId: string }
                    | { [key: string]: unknown; _tag: "display-name"; displayName: string };
                }
              | {
                  [key: string]: unknown;
                  _tag: "themed-logo";
                  logoUrl: string;
                  logoUrlDark?: string | null;
                }
            )
          | null;
      } | null;
      id: string;
      threadId: string;
      runId: string | null;
      nodeId: string | null;
      providerThreadId: string | null;
      providerTurnId: string | null;
      nativeItemRef: {
        [key: string]: unknown;
        driver: string;
        nativeId: string | null;
        strength: "strong" | "weak" | "none";
        fingerprint?: string | null;
        ordinal?: number | null;
      } | null;
      parentItemId: string | null;
      ordinal: number;
      status:
        | "idle"
        | "pending"
        | "running"
        | "waiting"
        | "completed"
        | "failed"
        | "cancelled"
        | "interrupted";
      title: string | null;
      startedAt: string | null;
      completedAt: string | null;
      updatedAt: string;
      type: "error";
      failure: {
        [key: string]: unknown;
        class:
          | "usage_limit"
          | "provider_error"
          | "transport_error"
          | "permission_error"
          | "validation_error"
          | "unknown";
        message: string;
        code: string | null;
        retryable: boolean | null;
        resetAt?: (string | null) | null;
      };
      retry?: {
        [key: string]: unknown;
        attempt: number;
        maxAttempts: number | null;
        retryDelayMs: number | null;
      } | null;
    };
  };
}) {
  const { recovery, item } = sectionState;
  return (
    <details className="mt-1 text-xs text-muted-foreground">
      <summary className="cursor-pointer">Connection details</summary>
      {recovery && <p>{item.failure.message}</p>}
      {item.failure.code ? `Code: ${item.failure.code} · ` : ""}Type: {item.failure.class}
      {"resetAt" in item.failure &&
        typeof item.failure.resetAt === "string" &&
        Number.isFinite(Date.parse(item.failure.resetAt)) &&
        ` · Resets ${new Date(item.failure.resetAt).toLocaleString()}`}
    </details>
  );
}
