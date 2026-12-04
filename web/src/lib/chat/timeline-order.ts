import type { PendingMessage } from "./session.ts";
import type { Projection } from "./projection.ts";

export type TimelineEcho = Pick<PendingMessage, "phase" | "submittedAt" | "localAttachments"> & {
  command: Pick<PendingMessage["command"], "messageId" | "text" | "attachments" | "context">;
};

type ProjectedItem = Projection["visibleTurnItems"][number];

/** Adapted from T3's anchored-message insertion (MIT; backend/LICENSE).
 * Keep sends ahead of replies arriving before their native timeline echo.
 */
export function mergeOptimisticMessages(
  items: readonly ProjectedItem[],
  optimistic: readonly TimelineEcho[],
  messages: Projection["messages"],
): (ProjectedItem | TimelineEcho)[] {
  const rows: (ProjectedItem | TimelineEcho)[] = [...items];
  const visible = new Set(
    items.flatMap(({ item }) => (item.type === "user_message" ? [item.messageId] : [])),
  );
  const sentAt = (pending: TimelineEcho) =>
    messages.find((message) => message.id === pending.command.messageId)?.createdAt ??
    pending.submittedAt;
  for (const pending of optimistic) {
    if (visible.has(pending.command.messageId)) continue;
    const at = sentAt(pending);
    const index = at
      ? rows.findIndex((row) => {
          const candidate = "item" in row ? row.item.startedAt : sentAt(row);
          return candidate != null && Date.parse(candidate) > Date.parse(at);
        })
      : -1;
    rows.splice(index === -1 ? rows.length : index, 0, pending);
  }
  return rows;
}
