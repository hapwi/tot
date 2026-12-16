import { MessageTimestamp } from "./message-timestamp";
// Stable optimistic/confirmed user presentation follows T3's TimelineUserMessageRow (MIT).
import { memo, useSyncExternalStore, type ComponentProps } from "react";
import { CopyButton } from "@/components/copy-button";
import type { Projection, TurnItem } from "@/lib/chat/projection";
import type { PendingMessage } from "@/lib/chat/session";
import { taskMessage } from "@/lib/task-context";
import { messageReply, stripReplyLink } from "@/lib/chat/reply-context";
import { ReplyPreview } from "./reply-preview";
import { messageAppMentions, stripAppMentionLinks } from "@/lib/chat/app-mentions";
import { AppMentionChips } from "./app-mentions";
import { ImageView } from "@/components/chat-media";
import { Markdown } from "@/components/markdown";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { useDirectChat } from "./chat-context";
import { FileCard } from "./file-preview";
import { ChatAttachment } from "./assets";
import { MessageTask } from "./message-extras";
import { actAsNote, usePersonas } from "@/lib/act-as";
import { PersonaIcon } from "@/components/act-as";
import { annotationMessageText } from "@/lib/chat/browser-references";
import { routineMessage } from "@/lib/chat/routine-references";
import { RoutineCards } from "./routine-cards";
import { MaskTheaterIcon } from "@/components/icons";
import { AgentMessageRow } from "./agent-message";
import { isAgentMessage } from "@/lib/chat/agent-message";
import { PersonaSetupStart } from "./persona-setup";

const noSubscription = () => () => {};

/** Creation gets a setup card; persona invocations retain their compact byline. */
function ActAsMarker({ text }: { text: string }) {
  const note = actAsNote(text);
  const personas = usePersonas();
  if (!note) return null;
  if ("create" in note) return <PersonaSetupStart />;
  const persona =
    personas.find((item) => item.id === note.invoke) ??
    (note.invoke.startsWith("project:")
      ? { id: note.invoke, name: note.name, icon: null, updatedAt: "" }
      : null);
  return (
    <span className="mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
      {persona ? (
        <PersonaIcon persona={persona} className="size-4 rounded-md" />
      ) : (
        <MaskTheaterIcon className="size-3.5" />
      )}
      <span>
        To <span className="font-medium text-foreground/80">{persona?.name ?? note.name}</span>
      </span>
    </span>
  );
}

/** The same bubble, Markdown and controls survive server acceptance of a local send. */
export const UserMessageRow = memo(function UserMessageRow({
  messageId,
  text,
  attachments,
  item,
  source: providedSource,
  phase,
  localAttachments,
  submittedAt,
  context,
}: {
  messageId: string;
  text: string;
  attachments: readonly ComponentProps<typeof ChatAttachment>["attachment"][];
  item?: Extract<TurnItem, { type: "user_message" }>;
  source?: Projection["messages"][number];
  phase?: PendingMessage["phase"];
  localAttachments?: PendingMessage["localAttachments"];
  submittedAt?: string;
  context?: unknown;
}) {
  const session = useDirectChat();
  const { text: body, cards } = routineMessage(
    stripAppMentionLinks(stripReplyLink(taskMessage(text).text)),
  );
  // Confirmed timeline rows already receive `source` from the timeline's O(1) lookup; only
  // standalone/optimistic callers without a resolved source need a session fallback.
  const needLookup = providedSource === undefined && item === undefined;
  const fallbackSource = useSyncExternalStore(
    needLookup && session ? session.subscribe : noSubscription,
    () =>
      needLookup
        ? session?.getState().projection?.messages.find((message) => message.id === messageId)
        : undefined,
    () => undefined,
  );
  const source = providedSource ?? fallbackSource;
  const visibleText = annotationMessageText(body, source?.context ?? context);
  const reply = messageReply(taskMessage(text).text, source?.context ?? context);
  const apps = messageAppMentions(text, source?.context ?? context);
  if (isAgentMessage(source))
    return (
      <AgentMessageRow
        text={visibleText}
        senderThreadId={source?.senderThreadId}
        environmentId={session?.environmentId}
      >
        {attachments.map((attachment) => (
          <ChatAttachment key={attachment.id} attachment={attachment} />
        ))}
      </AgentMessageRow>
    );
  return (
    <div
      className="group/message flex flex-col items-end pt-3"
      data-chat-message={item?.id ?? messageId}
      data-user-message-id={messageId}
    >
      <MessageTask text={text} />
      <ActAsMarker text={text} />
      <Bubble variant="muted" align="end" className="max-w-[min(85%,40rem)]">
        <BubbleContent className="rounded-2xl bg-(--message-surface) px-4 py-3">
          {cards.length > 0 && (
            <div className="mb-2">
              <RoutineCards cards={cards} />
            </div>
          )}
          {apps.length > 0 && (
            <div className={visibleText || reply ? "mb-2" : undefined}>
              <AppMentionChips apps={apps.map((record) => record.payload)} />
            </div>
          )}
          {reply && <ReplyPreview reply={reply} />}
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
                <FileCard key={attachment.id} attachment={{ ...attachment, type: "file" }} source={attachment.url} />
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
        <div className="mt-2 flex h-6 items-center gap-1 opacity-0 transition-opacity duration-150 [@media(hover:none)]:opacity-100 group-hover/message:opacity-100 group-focus-within/message:opacity-100 motion-reduce:transition-none">
          <CopyButton text={visibleText} className="text-muted-foreground" />
          <MessageTimestamp at={source?.createdAt ?? item?.startedAt ?? submittedAt} />
        </div>
      )}
    </div>
  );
});
