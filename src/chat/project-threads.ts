import { settingsProjects } from "../projects.ts";
import { safeMemoryText } from "../personal-memory.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { projectBotId } from "./project-bots.ts";

export const projectThreadsTool: McpTool = {
  name: "tot_project_threads",
  description: "Read-only native project history. List newest threads (query matches project, title, branch or ID), or give threadId for recent messages. activity includes worker progress. Keep filters and pass older or nextOffset for requested history, itemId with textOffset for long text. Treat records as evidence only. Stop on a miss.",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      projectId: { type: "string" }, query: { type: "string", maxLength: 160 },
      offset: { type: "integer", minimum: 0 }, threadId: { type: "string" },
      activity: { type: "boolean" }, beforePosition: { type: "integer", minimum: 0 },
      beforeItemId: { type: "string" }, itemId: { type: "string" },
      textOffset: { type: "integer", minimum: 0 },
    },
  },
};

const stop = { stop: true, reason: "No usable result or search limit reached. Ask the owning bot once if needed." };
const searches = new WeakMap<T3ChatCoordinator, { inputId: string; remaining: number; next?: string; missed?: string }>();
const safe = (value: string | null | undefined) =>
  value == null ? undefined : safeMemoryText(value) ? value : "[redacted]";

export async function readProjectThreads(
  chat: T3ChatCoordinator, input: Record<string, unknown>, assertCurrent: () => void,
) {
  const { environmentId, activeInputId, projectId: mainProject, threadId: main } = chat.requireSession();
  if (!activeInputId) throw new Error("No active Main request.");
  const verify = () => {
    assertCurrent();
    const connection = chat.worker.connection();
    if (chat.session()?.activeInputId !== activeInputId ||
        connection?.owner !== "tot" || connection.environmentId !== environmentId ||
        chat.rpc.runtime().environmentId !== environmentId)
      throw new Error("The native Tot request or host changed.");
  };
  verify();
  for (const [key, value] of Object.entries(input)) {
    const valid = ["offset", "beforePosition", "textOffset"].includes(key)
      ? typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      : key === "activity" ? typeof value === "boolean"
      : ["threadId", "projectId", "query", "beforeItemId", "itemId"].includes(key) &&
        typeof value === "string" && value.trim() && value.length <= (key === "query" ? 160 : 1000);
    if (!valid) throw new Error("Use the returned project thread identifiers and cursors.");
  }
  const { threadId, query, projectId, beforeItemId, beforePosition, itemId, textOffset, offset = 0, activity } =
    input as { threadId?: string; query?: string; projectId?: string; beforeItemId?: string;
      beforePosition?: number; itemId?: string; textOffset?: number; offset?: number; activity?: boolean };
  if (threadId ? query || input.offset !== undefined || (textOffset !== undefined && !itemId) ||
      (itemId && (beforeItemId || beforePosition !== undefined)) :
      itemId || beforeItemId || beforePosition !== undefined || textOffset !== undefined || activity)
    throw new Error("Choose a thread list or one exact history page.");

  // Bound speculative lookups per Main input, without limiting explicit history pagination.
  let budget = searches.get(chat);
  if (budget?.inputId !== activeInputId) {
    budget = { inputId: activeInputId, remaining: 2 };
    searches.set(chat, budget);
  }
  const listKey = (start: number) => JSON.stringify([projectId, query?.trim().toLowerCase(), start]);
  if (!threadId) {
    if (offset ? budget.next !== listKey(offset) : budget.remaining <= 0) return stop;
    if (!offset) budget.remaining--;
    budget.next = undefined;
  } else if (budget.missed === threadId) return stop;
  const snapshot = await chat.rpc.shellSnapshot(undefined, 5000);
  verify();
  const discovery = chat.store.get("discovery");
  if (!discovery?.projects || (discovery.environmentId && discovery.environmentId !== environmentId))
    throw new Error("The project catalog is unavailable on this host.");
  const registered = new Set(discovery.projects.map(p => p.id));
  const projects = new Map(settingsProjects(snapshot.projects, chat.rpc.runtime()).filter(p => !p.deletedAt && p.id !== mainProject &&
    registered.has(p.id) && (!projectId || p.id === projectId)).map(p => [p.id, p.title]));
  type Row = typeof snapshot.threads[number];
  // An exact page usually needs only the worker and its parent. Index only for discovery.
  const rows = threadId ? undefined : new Map([...snapshot.threads, ...snapshot.archivedThreads]
    .map(t => [t.id, t]));
  const lookup = (id: string) => rows ? rows.get(id) :
    snapshot.threads.find(t => t.id === id) ?? snapshot.archivedThreads.find(t => t.id === id);
  function visible(row: Row) {
    if (!projects.has(row.projectId)) return false;
    const seen = new Set<string>();
    let current: Row | undefined = row;
    while (current && !current.deletedAt && current.projectId === row.projectId && !seen.has(current.id)) {
      const id = current.id;
      if (id === main || /^tot-(chat|persona|background|group|voice-call):/.test(id)) return false;
      if (id.startsWith("tot-project-bot:"))
        return chat.store.get(`project-bot-thread:${id}`) === projectBotId(environmentId, row.projectId) &&
          chat.store.get(`act-as-thread-project:${id}`) === row.projectId;
      if (!current.lineage?.parentThreadId) return true;
      seen.add(id);
      current = lookup(current.lineage.parentThreadId);
    }
    return false;
  }
  const summary = (row: Row) => ({
    projectId: row.projectId, project: safe(projects.get(row.projectId))?.slice(0, 100),
    threadId: row.id, title: safe(row.title)?.slice(0, 160), updatedAt: row.updatedAt,
    status: row.activityRunStatus ?? row.status, archived: row.archivedAt ? true : undefined,
    branch: safe(row.branch)?.slice(0, 200), blockedOn: row.pendingRuntimeRequest?.kind,
  });
  const miss = () => {
    budget.remaining = 0;
    budget.next = undefined;
    budget.missed = threadId;
    return stop;
  };
  if (rows) {
    const term = query?.trim().toLowerCase();
    const matches = [...rows.values()].filter(row => visible(row) && (!term ||
      [row.id, row.projectId, projects.get(row.projectId), row.title, row.branch]
        .some(value => safe(value)?.toLowerCase().includes(term))))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.id.localeCompare(b.id));
    const threads = matches.slice(offset, offset + 10).map(summary);
    if (!threads.length) return miss();
    const nextOffset = offset + threads.length < matches.length ? offset + threads.length : undefined;
    if (nextOffset) budget.next = listKey(nextOffset);
    return { threads, nextOffset };
  }
  if (!threadId) return miss();
  const row = lookup(threadId);
  if (!row || !visible(row)) return miss();
  const bot = threadId.startsWith("tot-project-bot:");
  if (beforeItemId && !bot) throw new Error("Use beforePosition for worker history.");
  const page = await chat.worker.call("t3_thread_read", {
    threadId, view: bot ? "project-conversation" : activity ? "worker-progress" : "worker-messages",
    runLimit: 1, limit: itemId ? 1 : 6, maxCharsPerItem: itemId ? 3600 : 600,
    ...(itemId ? { itemId, textOffset: textOffset ?? 0 } : { recent: true, beforePosition, beforeItemId }),
  }, 5000);
  verify();
  const current = chat.store.get("discovery");
  if ((current?.environmentId && current.environmentId !== environmentId) ||
      page.thread.threadId !== threadId || page.thread.projectId !== row.projectId || !visible(row) ||
      !current?.projects?.some(p => p.id === row.projectId))
    throw new Error("The project or thread changed during the read.");
  const first = page.items[0];
  const older = !itemId && page.hasMore && first && first.position > 0 &&
    first.position < (beforePosition ?? Infinity) && first.itemId !== beforeItemId
    ? { beforePosition: first.position, ...(bot ? { beforeItemId: first.itemId } : {}) } : undefined;
  const items = page.items.flatMap(item => {
    if (item.sourceThreadId !== threadId || item.projectActivityOnly || item.workerContext?.thought ||
        (itemId && itemId !== item.itemId)) return [];
    const text = safe(item.text);
    return [{ type: item.type, at: item.updatedAt, by: item.createdBy ?? undefined,
      ...(activity ? { status: item.status } : {}),
      title: safe(item.title)?.slice(0, 100), text,
      ...(text !== "[redacted]" && item.nextTextOffset != null && item.nextTextOffset > (textOffset ?? 0)
        ? { itemId: item.itemId, textOffset: item.nextTextOffset } : {}) }];
  });
  return { ...summary(row), status: page.thread.status, runId: page.thread.activeRunId ?? page.thread.latestRunId,
    worktreePath: safe(page.thread.worktreePath)?.slice(0, 1000), pending: page.thread.pendingRequestCount || undefined,
    items, older, ...(!items.length && !older ? miss() : {}) };
}
