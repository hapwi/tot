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
