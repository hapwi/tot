import { ReplyIcon } from "@/components/icons";
import { REPLY_JUMP_EVENT, replyExcerpt, type ReplyRecord } from "@/lib/chat/reply-context";

/** Keep the source quote attached to a sent reply without competing with the new message. */
export function ReplyPreview({ reply }: { reply: ReplyRecord }) {
  return (
    <button
      type="button"
      data-slot="message-reply"
      aria-label="View replied message"
      title={replyExcerpt(reply)}
      className="mb-2 flex w-80 min-w-0 max-w-full items-center gap-2 text-left text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      onClick={() => window.dispatchEvent(new CustomEvent(REPLY_JUMP_EVENT, { detail: reply }))}
    >
      <ReplyIcon aria-hidden className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{replyExcerpt(reply)}</span>
    </button>
  );
}
