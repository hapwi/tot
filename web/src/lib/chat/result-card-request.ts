import { activeChatRun, chatMessageCommand, type ChatSessionState } from "./session.ts";
import { canSendChatMessage } from "./thread.ts";
import { replyContextForProvider, replyRecord, withReplyLink } from "./reply-context.ts";
import type { TotResultCard } from "../../../../backend/packages/shared/src/totResultCard.ts";

/** A user click asks in the same main conversation; it cannot steer another job or clear a draft. */
export function boxScoreRequest(state: ChatSessionState, environmentId: string, threadId: string,
  messageId: string | undefined, card: Extract<TotResultCard, { type: "score" }>) {
  if (!threadId.startsWith("tot-chat:") || state.projection?.thread.id !== threadId)
    throw new Error("Ask Tot for these player stats in the main conversation.");
  if (state.pending || !canSendChatMessage(state)) throw new Error("Wait for the conversation to reconnect or finish accepting your message.");
  const prefix = `tot-chat-message:${environmentId}:`;
  if (messageId?.startsWith("tot-chat-message:") && !messageId.startsWith(prefix)) throw new Error("This result belongs to another Tot environment.");
  const id = messageId?.startsWith(prefix) ? messageId.slice(prefix.length) : messageId;
  const original = state.projection.messages.find(message => message.id === id && message.role === "assistant");
  if (!original || original.threadId !== threadId) throw new Error("Reopen this saved result in the main conversation to request its player stats.");
  const reply = replyRecord({ environmentId, threadId, messageId: original.id, runId: original.runId, text: original.text });
  const text = `Show the full ${card.league} box score for ${card.teams[0].name} versus ${card.teams[1].name}${card.date ? ` on ${card.date}` : " from this saved result"}, including both teams’ player stats and totals. Keep it inside this conversation.`;
  const command = chatMessageCommand({ thread: state.projection.thread, projection: state.projection,
    text: withReplyLink(text, [reply]), attachments: [] });
  command.context = { version: 1, records: [replyContextForProvider(reply)] };
  // A detail request never interrupts an unrelated active turn. The normal native gates still apply.
  if (activeChatRun(state.projection)) { command.dispatchMode = { type: "queue_after_active" }; delete command.deliveryIntent; }
  return command;
}
