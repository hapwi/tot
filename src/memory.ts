import type { SQLInputValue } from "node:sqlite";
import type { MessageRow } from "./shared/records.ts";
import { WORKSPACE_ID } from "./engine.ts";
import { knowledgeDetails } from "./knowledge.ts";
import {
  memoryProfile,
  memoryScopes,
  safeMemoryText,
  exportPersonalMemory,
} from "./personal-memory.ts";
import type { Store } from "./store.ts";
export { exportPersonalMemory };

// Durable history retrieval is independent of a finite provider context window.
export function readMemory(
  store: Store,
  {
    projectId = WORKSPACE_ID,
    query = "",
    before,
    limit = 20,
    includeMatchedHistory = true,
    profileBudget = 7000,
  }: {
    projectId?: string;
    query?: string;
    before?: string;
    limit?: number;
    includeMatchedHistory?: boolean;
    profileBudget?: number;
  } = {},
) {
  const authorized = new Set(store.get("discovery")?.projects?.map((p) => p.id) ?? []);
  if (projectId !== WORKSPACE_ID && !authorized.has(projectId))
    throw new Error("This project is not in the authorized T3 inventory.");
  const scopes = projectId === WORKSPACE_ID ? [WORKSPACE_ID, ...authorized] : [projectId];
  const scope = `project_id IN (${scopes.map(() => "?").join(",")})`;
  const totalMessages =
    store.db.prepare(`SELECT count(*) AS total FROM messages WHERE ${scope}`).get(...scopes)
      ?.total ?? 0;
  const firstUserMessage =
    store.all(
      "messages",
      `${scope} AND role='user' ORDER BY created_at,rowid LIMIT 1`,
      ...scopes,
    )[0] ?? null;
  const count = Math.max(1, Math.min(50, Math.floor(Number(limit) || 20)));
  const conditions = [scope];
  const values: SQLInputValue[] = [...scopes];
  if (query) {
    for (const term of query.trim().slice(0, 500).split(/\s+/).filter(Boolean).slice(0, 12)) {
      conditions.push("text LIKE ? ESCAPE '\\'");
      values.push(`%${term.replace(/[\\%_]/g, (c) => "\\" + c)}%`);
    }
  }
  let boundary;
  if (before) {
    boundary = store.db
      .prepare(`SELECT rowid,created_at FROM messages WHERE id=? AND ${scope}`)
      .get(before, ...scopes);
    if (!boundary) throw new Error("Unknown history cursor in this scope.");
    conditions.push("(created_at < ? OR (created_at = ? AND rowid < ?))");
    values.push(boundary.created_at, boundary.created_at, boundary.rowid);
  }
  const messages = store.all(
    "messages",
    `${conditions.join(" AND ")} ORDER BY created_at DESC,rowid DESC LIMIT ?`,
    ...values,
    count + 1,
  );
  const hasMore = messages.length > count;
  const results = messages.slice(0, count);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 12);
  const scopeSet = new Set(scopes);
  const storedNotes = store
    .all("knowledge")
    .filter(
      (note) =>
        scopeSet.has(note.project_id) &&
        terms.every((term) => `${note.text} ${note.details ?? ""}`.toLowerCase().includes(term)),
    )
    .map((note) => ({
      projectId: note.project_id,
      text: note.text,
      ...knowledgeDetails(note),
      updatedAt: note.updated_at,
      source: "stored knowledge; not a fresh live check",
    }));
  return {
    scope: projectId,
    totalMessages,
    firstUserMessage,
    storedNotes,
    results,
    hasMore,
    nextCursor: hasMore ? results.at(-1)!.id : null,
    profile: memoryProfile(store, { projectId, query, budget: profileBudget }),
    matchedHistory:
      query && includeMatchedHistory
        ? searchConversation(store, { projectId, query, limit: count })
        : [],
  };
}

export function searchConversation(
  store: Store,
  { projectId = "__workspace__", query = "", limit = 5 } = {},
) {
  const scopes = memoryScopes(store, projectId);
  const terms = (query.match(/[\p{L}\p{N}_-]+/gu) ?? [])
    .filter(
      (term) =>
        term.length > 2 &&
        !/^(what|when|where|about|that|this|with|have|does|did|the|and|for|you|our|was|are|can|please|remember)$/i.test(
          term,
        ),
    )
    .slice(0, 12);
  if (!terms.length) return [];
  const match = terms.map((term) => '"' + term.replaceAll('"', '""') + '"').join(" OR ");
  return (
    store.db
      .prepare(
        `SELECT m.id,m.project_id,m.role,m.created_at,m.text FROM memory_message_search s JOIN messages m ON m.rowid=s.rowid WHERE memory_message_search MATCH ? AND m.project_id IN (${scopes.map(() => "?").join(",")}) ORDER BY rank LIMIT ?`,
      )
      .all(match, ...scopes, Math.min(10, limit)) as unknown as Pick<
      MessageRow,
      "id" | "project_id" | "role" | "created_at" | "text"
    >[]
  )
    .filter((row) => safeMemoryText(row.text))
    .map((row) => ({
      ...row,
      text: row.text.slice(0, 1200),
      source: "Stored conversation, not a fresh status check",
    }));
}
