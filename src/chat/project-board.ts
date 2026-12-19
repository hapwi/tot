import { projectWorkerHistory } from "../acting-for.ts";
import { pullRequestAssociations, pullRequestIdentity } from "../pull-requests.ts";
import { projectAuthorized } from "../connections.ts";
import { safeMemoryText } from "../personal-memory.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { activeProjectWork } from "./project-bots.ts";

export const projectBoardTool: McpTool = {
  name: "tot_project_board",
  description: "Read live ownership, branches and coordination notes for one registered project. Use delivery to trace requests to workers, PRs, checks and checkout cleanup, including finished work. Use this instead of status messages between workers. Set your own paths or dependency and check for overlap in one call. The board does not reserve files, stop work or grant approval.",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      action: { enum: ["read", "delivery", "set", "clear"] },
      offset: { type: "integer", minimum: 0, description: "Next delivery page." },
      requestId: { type: "string", description: "Limit delivery to an accepted request." },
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
  if (action !== "read" && action !== "delivery" && action !== "set" && action !== "clear")
    throw new Error("Choose read, delivery, set or clear.");
  const verify = () => {
    assertCurrent();
    if (!scope || (input.projectId !== undefined && input.projectId !== scope) ||
        chat.rpc.runtime().environmentId !== actor.environmentId ||
        !projectAuthorized(chat.store, scope, actor.environmentId))
      throw new Error("Choose an authorized project on this Tot host.");
  };
  verify();
  if (!scope) throw new Error("Choose an authorized project on this Tot host.");
  if (action === "delivery") {
    // The lightweight activity feed only retains four ended workers. Read the host's
    // authoritative inventory here, without reopening any conversation or asking its owner.
    const snapshot = await chat.rpc.shellSnapshot();
    verify();
    if (!snapshot.projects.some(project => project.id === scope && !project.deletedAt))
      throw new Error("Choose a registered project on this Tot host.");
    const { environmentId } = actor;
    const offset = typeof input.offset === "number" && Number.isSafeInteger(input.offset)
      ? Math.max(0, input.offset) : 0;
    const cards = new Map(chat.store.get("pull-request-cards", []).map(card => [card.id, card]));
    const bindings = Map.groupBy(projectWorkerHistory(chat.store, environmentId, scope), owner => owner.threadId);
    const workers = [...snapshot.threads, ...snapshot.archivedThreads]
      .filter(row => row.projectId === scope && !row.deletedAt &&
        row.lineage?.relationshipToParent === "subagent" &&
        row.lineage.parentThreadId?.startsWith("tot-project-bot:"))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.id.localeCompare(b.id))
      .flatMap(row => {
        const requests = bindings.get(row.id) ?? [];
        const requestIds = [...new Set(requests.map(owner => owner.originId))];
        if (input.requestId !== undefined && !requestIds.includes(String(input.requestId))) return [];
        return [{ row, requestIds, requests }];
      });
    const page = workers.slice(offset, offset + 20).map(({ row, requestIds, requests }) => {
      const receipt = chat.store.get<{ outcome: string; reason: string; localRemoved?: boolean; bytesFreed?: number;
        target?: { projectId: string; path: string; threadIds: string[]; branch: string } }>(
        `managed-closeout-worker-status:${environmentId}:${row.id}`);
      const cleanup = receipt?.target?.projectId === scope && receipt.target.threadIds.includes(row.id) &&
        (!row.worktreePath || (receipt.target.path === row.worktreePath && receipt.target.branch === row.branch))
        ? { outcome: receipt.outcome, reason: receipt.reason, localRemoved: receipt.localRemoved,
            bytesFreed: receipt.bytesFreed, branch: receipt.target.branch, path: receipt.target.path } : undefined;
      return {
        threadId: row.id, runId: row.activeRunId ?? row.latestRunId, requestIds,
        assignments: requests.map(({ originId, taskId, runId }) => ({ requestId: originId, taskId, runId })),
        title: row.title?.slice(0, 180),
        status: row.activityRunStatus ?? row.status, archived: Boolean(row.archivedAt),
        settled: row.settledOverride !== "active" && Boolean(row.settledAt || row.settledOverride === "settled"),
        branch: row.branch, worktreePath: row.worktreePath, cleanup,
        pullRequests: (row.pullRequests ?? []).flatMap(pr => {
          if (pr.source === "stack-dismissed") return [];
          let id: string;
          try { id = pullRequestIdentity(pr); } catch { return []; }
          // A shared worker is not proof that every ask on it touched this PR.
          const links = pullRequestAssociations(cards.get(id));
          return [{
            requestIds: [...new Set(links.flatMap(link =>
              link.threadId === row.id && link.environmentId === environmentId &&
                (!link.projectId || link.projectId === scope) && requestIds.includes(link.workId) ? [link.workId] : []))],
            url: pr.url, repository: pr.repository, number: pr.number, state: pr.snapshot?.state ?? "unknown",
            checks: pr.snapshot?.checksState, review: pr.snapshot?.reviewDecision,
            head: pr.snapshot?.headBranch, base: pr.snapshot?.baseBranch, stack: pr.stack?.layers,
          }];
        }),
      };
    });
    return { projectId: scope, workers: page, total: workers.length,
      nextOffset: offset + page.length < workers.length ? offset + page.length : null };
  }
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
