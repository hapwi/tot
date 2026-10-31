import type { Agent, TaskReference } from "./api.ts";
import type { Projection } from "./chat/projection.ts";
import { chatMessageCommand } from "./chat/session.ts";
import { attachTaskReference } from "./task-context.ts";

/** The selected worker supplies context; only Tot's main conversation receives a user command. */
export function threadReplyCommand(
  main: { environmentId: string; projection: Projection },
  agent: Pick<Agent, "threadId" | "environmentId" | "title">,
  text: string,
  reference?: TaskReference | null,
) {
  if (!text.trim()) throw new Error("Write a follow-up first.");
  if (agent.environmentId !== main.environmentId || agent.threadId === main.projection.thread.id)
    throw new Error("This conversation's environment changed. Reopen it before replying.");
  if (reference && !reference.threadIds.includes(agent.threadId))
    throw new Error("The selected task no longer owns this conversation.");
  const context = reference ? { ...reference, threadIds: [agent.threadId] } : null;
  const label = agent.title.replace(/[\[\]\r\n]/g, " ");
  const message = context ? attachTaskReference(text, context)
    : `Regarding [${label}](t3-thread://v1/${agent.threadId})\n\n${text}`;
  return chatMessageCommand({ thread: main.projection.thread, projection: main.projection,
    text: message, attachments: [] });
}
