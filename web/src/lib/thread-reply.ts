import type { TaskReference, WorkSummaryItem } from "./api.ts";
import type { ReplyRecord } from "./chat/reply-context.ts";
import { taskReference } from "./task-presentation.ts";

/** Quoting worker history adds context to Tot; it never dispatches to that worker. */
export function workerReplyReference(
  environmentId: string,
  reply: ReplyRecord,
  tasks: readonly WorkSummaryItem[],
): TaskReference | null {
  if (reply.payload.environmentId !== environmentId) return null;
  const task = tasks.find((item) =>
    item.threads.some(
      (thread) =>
        thread.threadId === reply.payload.threadId &&
        (!thread.environmentId || thread.environmentId === environmentId),
    ),
  );
  return task ? { ...taskReference(task), threadIds: [reply.payload.threadId] } : null;
}

/** Retain drafts from the earlier worker-only composer until their next explicit Reply. */
export function legacyThreadReplyKey(
  main: { environmentId: string; threadId: string },
  reply: ReplyRecord,
) {
  return `tot:thread-reply:${JSON.stringify([main.environmentId, main.threadId, reply.payload.environmentId, reply.payload.threadId])}`;
}
