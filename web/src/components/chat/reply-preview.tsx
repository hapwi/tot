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
      className="mb-2 flex w-full min-w-0 items-start gap-2 rounded-sm border-l-2 border-foreground/20 py-0.5 pl-2.5 text-left outline-none hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring/50"
      onClick={() => window.dispatchEvent(new CustomEvent(REPLY_JUMP_EVENT, { detail: reply }))}
    >
      <ReplyIcon aria-hidden className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[11px] text-muted-foreground">Replying to a message</span>
        <span className="line-clamp-2 text-xs leading-relaxed text-foreground/70">{replyExcerpt(reply)}</span>
      </span>
    </button>
  );
}
