import { projectAuthorized } from "../connections.ts";
import { safeMemoryText } from "../personal-memory.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { activeProjectWork } from "./project-bots.ts";

export const projectBoardTool: McpTool = {
  name: "tot_project_board",
  description: "Read live ownership, branches and coordination notes for one registered project. Use this instead of status messages between workers. Set your own paths or dependency and check for overlap in one call. The board does not reserve files, stop work or grant approval.",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      action: { enum: ["read", "set", "clear"] },
      projectId: { type: "string", description: "Required in Main without a project. Project bots and workers use their bound project." },
      note: { type: "string", maxLength: 240, description: "What you own or a dependency. No secrets." },
      paths: { type: "array", maxItems: 8, items: { type: "string", maxLength: 140 },
        description: "Exact repo-relative files or folders. Compare them with live owners before editing." },
    },
  },
};

type BoardActor = { environmentId: string; projectId?: string; threadId?: string; runId?: string };
type Note = { originRunId: string; text: string; paths?: string[] };
const noteKey = (environmentId: string, projectId: string, threadId: string) =>
  `project-board-note:${JSON.stringify([environmentId, projectId, threadId])}`;

export async function projectBoard(
  chat: Pick<T3ChatCoordinator, "store" | "rpc" | "projectWorkFeed">,
  actor: BoardActor,
  input: Record<string, unknown>,
  assertCurrent: () => void,
) {
  const scope = actor.projectId ?? (typeof input.projectId === "string" ? input.projectId : null);
  const action = input.action ?? "read";
  if (action !== "read" && action !== "set" && action !== "clear")
    throw new Error("Choose read, set or clear.");
  const verify = () => {
    assertCurrent();
    if (!scope || (input.projectId !== undefined && input.projectId !== scope) ||
        chat.rpc.runtime().environmentId !== actor.environmentId ||
        !projectAuthorized(chat.store, scope, actor.environmentId))
      throw new Error("Choose an authorized project on this Tot host.");
  };
  verify();
  if (!scope) throw new Error("Choose an authorized project on this Tot host.");
  if (action !== "read") {
    if (!actor.projectId || !actor.threadId || !actor.runId)
      throw new Error("Only an active project owner can edit its own board entry.");
    const key = noteKey(actor.environmentId, scope, actor.threadId);
    const previous = chat.store.get<Note>(key);
    if (action === "clear") {
      // A stale run cannot erase a new run's entry.
      if (previous?.originRunId === actor.runId) chat.store.delete(key);
      return { saved: false, threadId: actor.threadId };
    }
    const text = typeof input.note === "string" ? input.note.trim() : "";
    const values = input.paths ?? [];
    if (text.length > 240 || (text && !safeMemoryText(text)) ||
        !Array.isArray(values) || values.length > 8 || (!text && !values.length) ||
        values.some((value) => typeof value !== "string" || value.length > 140 ||
          !safeMemoryText(value) || value.includes("\\") ||
          value.split("/").some((part) => !part || part === "." || part === ".." || part === ".git")))
      throw new Error("Use a short note or exact repo-relative paths without credentials.");
    const paths = [...new Set(values as string[])].sort();
    if (previous?.originRunId !== actor.runId || previous.text !== text ||
        JSON.stringify(previous.paths ?? []) !== JSON.stringify(paths))
      chat.store.set(key, { originRunId: actor.runId, text, paths } satisfies Note);
  }
  const current = chat.projectWorkFeed?.view(actor.environmentId);
  const snapshot = current?.live ? current.snapshot : await chat.rpc.shellSnapshot().catch((error) => {
    if (action === "set") return null;
    throw error;
  });
  verify();
  if (!snapshot) return { saved: true, threadId: actor.threadId, overlaps: [], coverage: "unavailable" };
  const activity = activeProjectWork(chat.store, snapshot, scope);
  const visible = activity.slice(0, 24);
  const ids = new Set(visible.map(({ threadId }) => threadId));
  const threads = new Map(snapshot.threads.flatMap((thread) => ids.has(thread.id) ? [[thread.id, thread] as const] : []));
  const owners = visible.map(({ threadId, runId, title, status, kind }) => {
    const entry = chat.store.get<Note>(noteKey(actor.environmentId, scope, threadId));
    return { threadId, runId, title, status, kind, branch: threads.get(threadId)?.branch ?? null,
      ...(runId && entry?.originRunId === runId ? { note: entry.text, paths: entry.paths ?? [] } : {}) };
  });
  if (action === "set" && actor.threadId && actor.runId) {
    const mine = chat.store.get<Note>(noteKey(actor.environmentId, scope, actor.threadId))?.paths ?? [];
    const overlaps = owners.flatMap((row) => {
      if (row.threadId === actor.threadId) return [];
      const paths = mine.filter((a) => row.paths?.some((b) => a === b || a.startsWith(b + "/") || b.startsWith(a + "/")));
      return paths.length ? [{ threadId: row.threadId, branch: row.branch, paths }] : [];
    });
    return { saved: true, threadId: actor.threadId, overlaps, coverage: visible.length === activity.length ? "complete" : "partial" };
  }
  return { projectId: scope, owners, total: activity.length };
}
