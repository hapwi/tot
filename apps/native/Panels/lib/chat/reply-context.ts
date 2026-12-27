import { isRecord } from "../../../../../src/shared/json.ts";
import { contextId } from "./draft-context.ts";

/**
 * A reply travels as a T3 message-context record of a forward-compatible kind, referenced from the
 * message text so T3 projects its payload to the model. It quotes history and carries no authority.
 */
export const REPLY_KIND = "tot-reply";
export const REPLY_EVENT = "tot-chat-reply";
export const MESSAGE_RECIPIENT_EVENT = "tot-chat-message-recipient";
export const REPLY_JUMP_EVENT = "tot-chat-reply-jump";
const QUOTE_MAX = 2000;
const EXCERPT_MAX = 240;
const link = /\s*\[[^\]\n]*\]\(t3-context:\/\/v1\/tot-reply\/[A-Za-z0-9_-]{1,128}\)\s*$/;

export type ReplyRecord = {
  version: 1;
  contextId: string;
  kind: typeof REPLY_KIND;
  label: string;
  preview?: string;
  payload: {
    environmentId: string;
    threadId: string;
    messageId: string;
    runId: string | null;
    personaId?: string;
    quote: string;
  };
};

const collapse = (value: string) => value.replace(/\s+/g, " ").trim();

export function replyRecord(input: {
  environmentId: string;
  threadId: string;
  messageId: string;
  runId: string | null;
  personaId?: string;
  text: string;
}): ReplyRecord {
  const quote = input.text.trim();
  return {
    version: 1,
    contextId: contextId(REPLY_KIND, input.messageId),
    kind: REPLY_KIND,
    label: `Replying to ${collapse(quote).slice(0, 80)}`.replace(/[[\]\\]/g, " "),
    preview: quote.length <= QUOTE_MAX ? quote : `${quote.slice(0, QUOTE_MAX - 1)}…`,
    payload: {
      environmentId: input.environmentId,
      threadId: input.threadId,
      messageId: input.messageId,
      runId: input.runId,
      ...(input.personaId ? { personaId: input.personaId } : {}),
      quote: quote.length <= EXCERPT_MAX ? quote : `${quote.slice(0, EXCERPT_MAX - 1)}…`,
    },
  };
}

export function asReplyRecord(value: unknown): ReplyRecord | null {
  if (!isRecord(value) || value.kind !== REPLY_KIND || !isRecord(value.payload)) return null;
  const { payload } = value;
  return value.version === 1 &&
    typeof value.contextId === "string" &&
    typeof value.label === "string" &&
    (value.preview === undefined || typeof value.preview === "string") &&
    typeof payload.environmentId === "string" &&
    typeof payload.threadId === "string" &&
    typeof payload.messageId === "string" &&
    (payload.runId === null || typeof payload.runId === "string") &&
    (payload.personaId === undefined || typeof payload.personaId === "string") &&
    typeof payload.quote === "string"
    ? (value as ReplyRecord)
    : null;
}

/** Display-only plain text for the composer preview; the quoted payload is never altered. */
export const replyExcerpt = (reply: ReplyRecord) =>
  collapse(
    (reply.preview ?? reply.payload.quote)
      .replace(/```[^\n]*\n?/g, " ")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
      .replace(/(\*\*|__|~~|`)/g, "")
      .replace(/(^|\s)[*_]+|[*_]+(?=\s|$)/g, "$1"),
  );

/** Keep the display preview local; older saved replies also send only a small excerpt. */
export function replyContextForProvider(value: unknown): unknown {
  const reply = asReplyRecord(value);
  if (!reply) return value;
  const { preview: _preview, ...record } = reply;
  return {
    ...record,
    payload: {
      ...record.payload,
      quote:
        record.payload.quote.length <= EXCERPT_MAX
          ? record.payload.quote
          : `${record.payload.quote.slice(0, EXCERPT_MAX - 1)}…`,
    },
  };
}

/** Keep only one reply: the newest replaces any earlier one, and null clears it. */
export function withReply(records: unknown[], reply: ReplyRecord | null): unknown[] {
  const rest = records.filter((record) => !asReplyRecord(record));
  return reply ? [reply, ...rest] : rest;
}

/** The reference T3 needs in the message text to project the record to the model. */
export function withReplyLink(text: string, records: unknown[]) {
  const reply = records.map(asReplyRecord).find(Boolean);
  return reply
    ? `${text.trimEnd()}\n\n[Reply to earlier message](t3-context://v1/${REPLY_KIND}/${reply.contextId})`
    : text;
}

export const stripReplyLink = (text: string) => text.replace(link, "");

/** Resolve only the record actually referenced by this message, including after acceptance. */
export function messageReply(text: string, context: unknown): ReplyRecord | null {
  const reference = link.exec(text)?.[0]?.match(/tot-reply\/([A-Za-z0-9_-]{1,128})\)/)?.[1];
  if (!reference || !isRecord(context) || context.version !== 1 || !Array.isArray(context.records))
    return null;
  return (
    context.records.map(asReplyRecord).find((record) => record?.contextId === reference) ?? null
  );
}
