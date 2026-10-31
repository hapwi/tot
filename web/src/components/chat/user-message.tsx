// Stable optimistic/confirmed user presentation follows T3's TimelineUserMessageRow (MIT).
import { memo, useSyncExternalStore, type ComponentProps } from "react";
import { CopyButton } from "@/components/copy-button";
import type { TurnItem } from "@/lib/chat/projection";
import type { PendingMessage } from "@/lib/chat/session";
import { taskMessage } from "@/lib/task-context";
import { stripReplyLink } from "@/lib/chat/reply-context";
import { ImageView } from "@/components/chat-media";
import { Markdown } from "@/components/markdown";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { useDirectChat } from "./chat-context";
import { ChatAttachment } from "./assets";
import { MessageTask } from "./message-extras";
import { actAsNote, usePersonas } from "@/lib/act-as";
import { PersonaIcon } from "@/components/act-as";
import { MaskTheaterIcon } from "@/components/icons";
import { AgentMessageRow } from "./agent-message";
import { isAgentMessage } from "@/lib/chat/agent-message";

const noSubscription = () => () => {};

/** A quiet marker above a message that called a persona, or started making one. */
function ActAsMarker({ text }: { text: string }) {
  const note = actAsNote(text);
  const personas = usePersonas();
  if (!note) return null;
  const persona = "invoke" in note ? personas.find((item) => item.id === note.invoke) : null;
  return (
    <span className="mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
      {persona ? (
        <PersonaIcon persona={persona} className="size-4 rounded-[5px]" />
      ) : (
        <MaskTheaterIcon className="size-3.5" />
      )}
      {"invoke" in note ? (
        <span>
          To <span className="font-medium text-foreground/80">{persona?.name ?? note.name}</span>
        </span>
      ) : (
        <span>Creating a persona</span>
      )}
    </span>
  );
}

/** The same bubble, Markdown and controls survive server acceptance of a local send. */
export const UserMessageRow = memo(function UserMessageRow({
  messageId,
  text,
  attachments,
  item,
  phase,
  localAttachments,
}: {
  messageId: string;
  text: string;
  attachments: readonly ComponentProps<typeof ChatAttachment>["attachment"][];
  item?: Extract<TurnItem, { type: "user_message" }>;
  phase?: PendingMessage["phase"];
  localAttachments?: PendingMessage["localAttachments"];
}) {
  const session = useDirectChat();
  const visibleText = stripReplyLink(taskMessage(text).text);
  const source = useSyncExternalStore(session?.subscribe ?? noSubscription,
    () => session?.getState().projection?.messages.find(message => message.id === messageId),
    () => undefined);
  if (isAgentMessage(source)) return <AgentMessageRow text={visibleText}
    senderThreadId={source?.senderThreadId} environmentId={session?.environmentId}>
    {attachments.map(attachment => <ChatAttachment key={attachment.id} attachment={attachment} />)}
  </AgentMessageRow>;
  return (
    <div
      className="group/message flex flex-col items-end pt-3"
      data-chat-message={item?.id ?? messageId}
      data-user-message-id={messageId}
    >
      <MessageTask item={item} text={text} />
      <ActAsMarker text={text} />
      <Bubble variant="muted" align="end" className="max-w-[min(85%,40rem)]">
        <BubbleContent className="rounded-2xl bg-(--message-surface) px-4 py-3">
          {visibleText && (
            <Markdown
              text={visibleText}
              messageId={
                session ? `tot-chat-message:${session.environmentId}:${messageId}` : undefined
              }
            />
          )}
          <div className="flex flex-wrap gap-2">
            {localAttachments?.map((attachment) =>
              attachment.type === "image" ? (
                <div
                  key={attachment.id}
                  className="aspect-[4/3] w-[101px] max-w-full overflow-hidden rounded-lg border border-border/80 bg-background/70"
                >
                  <ImageView
                    url={attachment.url}
                    alt={attachment.name}
                    className="block size-full"
                    imageClassName="block size-full object-cover"
                  />
                </div>
              ) : (
                <span key={attachment.id} className="text-xs text-muted-foreground">
                  {attachment.name}
                </span>
              ),
            )}
            {attachments.map((attachment) => (
              <ChatAttachment key={attachment.id} attachment={attachment} />
            ))}
          </div>
          {phase === "uploading" && (
            <span role="status" className="mt-1 block text-xs text-muted-foreground">
              Uploading attachments…
            </span>
          )}
        </BubbleContent>
      </Bubble>
      {visibleText && (
        <div className="tot-message-actions mt-2 flex h-6 items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/message:opacity-100 group-focus-within/message:opacity-100 motion-reduce:transition-none">
          <CopyButton text={visibleText} className="text-muted-foreground" />
        </div>
      )}
    </div>
  );
});
