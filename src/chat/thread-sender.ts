import type { T3ToolOutput } from "../shared/t3-contracts.ts";

type Item = T3ToolOutput<"t3_thread_read">["items"][number];
type Owner = { id: string; name: string; projectBot?: boolean; projectId?: string };

export type ThreadSender =
  | { kind: "main" | "worker"; name: string }
  | { kind: "projectBot" | "persona"; name: string; id: string };

export function threadSender(item: Item, scope: {
  threadId: string;
  projectId: string;
  mainThreadId?: string;
  mainName: string;
  owner: (id: string) => Owner | undefined;
  legacyMain: (messageId: string) => boolean;
  assignedBot: (messageId: string, senderThreadId: string | null | undefined) => Owner | undefined;
}): ThreadSender | undefined {
  if (item.type !== "user_message" || item.createdBy === "system") return;
  const id = item.senderThreadId;
  if (id && item.createdBy !== "agent") return;
  // These receipts are bound to the destination environment, thread and message.
  if (item.messageId && item.sourceThreadId === scope.threadId) {
    if (!id && scope.legacyMain(item.messageId)) return { kind: "main", name: scope.mainName };
    if (item.createdBy === "agent") {
      const bot = scope.assignedBot(item.messageId, id);
      if (bot) return { kind: "projectBot", id: bot.id, name: bot.name };
    }
  }
  if (!id) return;
  if (id === scope.mainThreadId) return { kind: "main", name: scope.mainName };
  const owner = scope.owner(id);
  if (owner) {
    if (!owner.projectBot) return { kind: "persona", id: owner.id, name: owner.name };
    if (owner.projectId === scope.projectId) return { kind: "projectBot", id: owner.id, name: owner.name };
    return;
  }
  // The backend only returns shell titles for same-project senders. Trim
  // generated multiline briefs rather than putting them into a chat header.
  const name = item.senderThreadTitle?.split(/[\r\n]/u, 1)[0]?.trim();
  if (name && !/^(?:Act as the |You are )/iu.test(name))
    return { kind: "worker", name: Array.from(name).slice(0, 120).join("") };
}

// Project history omits internal briefs. Recover only the public requests used
// by Main, keyed by the exact run that returned the result or is still working.
export function projectRequests(store: Pick<import("../store.ts").Store, "statement">,
  environment: string, thread: string, bot: string, items: readonly Item[]) {
  const requests = new Map<string, string>();
  const runs = new Set(items.flatMap(item =>
    item.type === "assistant_message" && item.sourceThreadId === thread && item.runId ? [item.runId] : []));
  for (const item of items) {
    if (item.type === "user_message" && item.createdBy === "user" && item.runId) runs.delete(item.runId);
  }
  if (!runs.size) return requests;
  const rows = store.statement(`
    WITH deliveries AS (
      SELECT json_extract(d.value,'$.messageId') AS message, json_extract(d.value,'$.request') AS request
      FROM settings d
      JOIN settings sender ON sender.key = 'tot-handoff-sender:' || ? || ':' || ? || ':' || json_extract(d.value,'$.messageId')
      WHERE d.key GLOB 'act-as-delivered:project-bot:*'
        AND json_extract(d.value,'$.threadId') = ?
    )
    SELECT json_extract(r.value,'$.runId') AS run, d.request FROM deliveries d
      JOIN settings r ON r.key = 'act-as-result:' || d.message
    UNION ALL
    SELECT json_extract(p.value,'$.runId'), d.request FROM settings pending, json_each(pending.value) p
      JOIN deliveries d ON d.message = json_extract(p.value,'$.messageId')
      WHERE pending.key = 'act-as-pending:' || ? AND json_extract(p.value,'$.threadId') = ?
  `).all(environment, thread, thread, bot, thread);
  for (const { run, request } of rows) {
    if (typeof run === "string" && runs.has(run) && typeof request === "string" && request.trim())
      requests.set(run, request);
  }
  return requests;
}
