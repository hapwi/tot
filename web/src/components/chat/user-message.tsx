// Stable optimistic/confirmed user presentation follows T3's TimelineUserMessageRow (MIT).
import { memo, type ComponentProps } from "react";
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
  return (
    <div
      className="group/message flex flex-col items-end py-3"
      data-chat-message={item?.id ?? messageId}
      data-user-message-id={messageId}
    >
      <MessageTask item={item} text={text} />
      <Bubble variant="muted" align="end" className="max-w-[min(85%,40rem)]">
        <BubbleContent className="rounded-3xl bg-muted px-4 py-3">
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
          {phase === "unconfirmed" && (
            <span role="status" className="mt-1 block text-xs text-muted-foreground">
              Acceptance unconfirmed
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
