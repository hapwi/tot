import { actAsReply, type PersonaSummary } from "@/lib/act-as";
import type { Persona } from "@/components/act-as";
import type { Projection, TurnItem } from "./projection";
import type { PendingMessage } from "./session";
import { mergeOptimisticMessages } from "./timeline-order";
import { taskMessage } from "@/lib/task-context";
import { stripReplyLink } from "./reply-context";
import { personaSetupMessages, type PersonaSetup } from "@/lib/persona-setup";
import { internalBackgroundItem, mainConversationNotice } from "./background-visibility";
import { imageGenerationState, type ImageGenerationState } from "./image-generation";
import { isActivityItem } from "./activity";
import { isUsageVisualItem } from "./usage-visual";
import { isRoutineVisualItem } from "./routine-visual";
import { isPublishedHtmlItem } from "./visual";
import { projectBotMessageText } from "@/lib/persona-routing";
export type ProjectedItem = Projection["visibleTurnItems"][number];
export type Row =
  | { key: string; kind: "optimistic"; message: PendingMessage }
  | { key: string; kind: "visual"; row: ProjectedItem }
  | {
      key: string;
      kind: "image-generation";
      state: ImageGenerationState;
      personaId?: string;
      personaName?: string;
      sourceMessageId?: string;
    }
  | {
      key: string;
      kind: "message";
      row: ProjectedItem;
      source?: Projection["messages"][number];
      setup?: PersonaSetup;
      setupPersona?: Persona;
      /** The routine execution whose card this reply sits under. */
      routine?: string;
    }
  | {
      key: string;
      kind: "routine";
      run: import("../../../../src/routine-timeline.ts").RoutineTimelineRun;
    }
  | { key: string; kind: "activity"; rows: ProjectedItem[] };

export function messageContent(item: TurnItem, source?: Projection["messages"][number]) {
  const raw =
    "text" in item && typeof item.text === "string"
      ? item.text
      : item.type === "proposed_plan"
        ? item.markdown
        : "";
  const text = item.type === "user_message" && item.creationSource === "server" &&
    item.threadId.startsWith("tot-project-bot:") && item.context?.totProjectContext === undefined
    ? projectBotMessageText(raw)
    : raw;
  const attachments =
    source?.attachments ??
    ("attachments" in item && Array.isArray(item.attachments) ? item.attachments : []);
  const visible = stripReplyLink(taskMessage(text).text);
  const persona = item.type === "assistant_message" ? actAsReply(visible) : null;
  return {
    text,
    visibleText: persona ? persona.text : visible,
    attachments,
    personaId: persona?.id ?? null,
  };
}

export function hasVisibleContent(item: TurnItem, source?: Projection["messages"][number]) {
  const { visibleText, attachments } = messageContent(item, source);
  return visibleText.trim() !== "" || attachments.length > 0;
}
export function directTimelineRows(
  items: Projection["visibleTurnItems"],
  resultOnly: ReadonlySet<string> = new Set(),
  optimistic: readonly PendingMessage[] = [],
  messages: Projection["messages"] = [],
  fullActivity = false,
  personas: readonly PersonaSummary[] = [],
): Row[] {
  const rows: Row[] = [];
  const personasById = new Map(personas.map((persona) => [persona.id, persona]));
  const messagesById = new Map(messages.map((message) => [String(message.id), message]));
  const ordered = mergeOptimisticMessages(items, optimistic, messages);
  const setup = personaSetupMessages(
    ordered.map((row) => {
      if (!("item" in row))
        return {
          id: row.command.messageId,
          type: "user_message",
          text: row.command.text,
          startedAt: row.submittedAt,
        };
      const item = row.item;
      return item.type === "user_message" && !item.startedAt
        ? { ...item, startedAt: messagesById.get(String(item.messageId))?.createdAt }
        : item;
    }),
    personas,
  );
  const byId = new Map(
    ordered.flatMap((row) => ("item" in row ? [[String(row.item.id), row] as const] : [])),
  );
  for (const row of ordered) {
    if (!("item" in row)) {
      rows.push({ key: `user:${row.command.messageId}`, kind: "optimistic", message: row });
      continue;
    }
    const item = row.item;
    const source = "messageId" in item ? messagesById.get(String(item.messageId)) : undefined;
    if (!fullActivity && internalBackgroundItem(item)) continue;
    const image = imageGenerationState(item);
    if (image) {
      const owner = personas.find(persona => persona.threadId === row.sourceThreadId);
      rows.push({
        key: `image-generation:${row.sourceThreadId}:${row.sourceItemId}`,
        kind: "image-generation",
        state: image,
        personaId: owner?.id,
        personaName: owner?.name,
      });
    } else if (isPublishedHtmlItem(item) || isUsageVisualItem(item) || isRoutineVisualItem(item)) {
      rows.push({ key: `visual:${row.sourceThreadId}:${row.sourceItemId}`, kind: "visual", row });
    } else if (
      item.type === "user_message" ||
      item.type === "assistant_message" ||
      item.type === "proposed_plan"
    ) {
      if (
        hasVisibleContent(item, source) ||
        (item.type === "assistant_message" && resultOnly.has(String(item.messageId)))
      ) {
        const state = setup.get(item.id);
        if (state && state.anchorId !== item.id) continue;
        const content = state ? (byId.get(state.contentId) ?? row) : row;
        const displayed = content.item;
        rows.push({
          key: state
            ? `persona-setup:${state.flowId}`
            : item.type === "user_message"
              ? `user:${item.messageId}`
              : `${row.sourceThreadId}:${row.sourceItemId}`,
          kind: "message",
          row: content,
          source: "messageId" in displayed ? messagesById.get(String(displayed.messageId)) : source,
          setup: state,
          setupPersona: state?.id ? personasById.get(state.id) : undefined,
        });
      }
    } else if (mainConversationNotice(item) || (fullActivity && isActivityItem(item))) {
      const previous = rows.at(-1);
      if (previous?.kind === "activity") previous.rows.push(row);
      else
        rows.push({
          key: `activity:${row.sourceThreadId}:${row.sourceItemId}`,
          kind: "activity",
          rows: [row],
        });
    }
  }
  if (!fullActivity)
    for (const persona of personas) {
      if (!persona.working) continue;
      for (const image of persona.imageGenerations ?? []) {
        if (image.status !== "pending" && image.status !== "running") continue;
        const key = `image-generation:${image.threadId}:${image.id}`;
        if (rows.some((row) => row.key === key)) continue;
        const imageRow: Row = {
          key,
          kind: "image-generation",
          state: { status: image.status },
          personaId: persona.id,
          personaName: persona.name,
          sourceMessageId: image.sourceMessageId,
        };
        let index = image.sourceMessageId
          ? rows.findIndex((row) =>
              row.kind === "optimistic"
                ? row.message.command.messageId === image.sourceMessageId
                : row.kind === "message" &&
                  row.row.item.type === "user_message" &&
                  String(row.row.item.messageId) === image.sourceMessageId,
            )
          : -1;
        if (index < 0) rows.push(imageRow);
        else {
          while (
            rows[index + 1]?.kind === "image-generation" &&
            (rows[index + 1] as Extract<Row, { kind: "image-generation" }>).sourceMessageId ===
              image.sourceMessageId
          )
            index++;
          rows.splice(index + 1, 0, imageRow);
        }
      }
    }
  return rows;
}
