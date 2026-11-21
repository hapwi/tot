import type { ReplyRecord } from "./chat/reply-context.ts";

/** Retain drafts from the earlier worker-only composer until their next explicit Reply. */
export function legacyThreadReplyKey(
  main: { environmentId: string; threadId: string },
  reply: ReplyRecord,
) {
  return `tot:thread-reply:${JSON.stringify([main.environmentId, main.threadId, reply.payload.environmentId, reply.payload.threadId])}`;
}
