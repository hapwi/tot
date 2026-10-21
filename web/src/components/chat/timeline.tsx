import { useEffect, useMemo, useState, type RefObject } from "react";
import { LegendList } from "@legendapp/list/react";
import { ArrowDownIcon, CopyIcon, ChevronRightIcon, WrenchIcon } from "lucide-react";
import { useDirectChat, useDirectChatState } from "./chat-context";
import { ChatAttachment } from "./assets";
import { PublishedVisual } from "./visual";
import type { Projection, TurnItem } from "@/lib/chat/projection";
import { activeChatRun } from "@/lib/chat/session";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import {
  useTimelineFollow,
  MAINTAIN_SCROLL_AT_END,
  MAINTAIN_VISIBLE_CONTENT_POSITION,
} from "@/hooks/use-timeline-follow";
import { cn } from "@/lib/utils";

type ProjectedItem = Projection["visibleTurnItems"][number];
type Row =
  | { key: string; kind: "visual"; row: ProjectedItem }
  | { key: string; kind: "message"; row: ProjectedItem }
  | { key: string; kind: "activity"; rows: ProjectedItem[] };
export function directTimelineRows(items: Projection["visibleTurnItems"]): Row[] {
  const rows: Row[] = [];
  for (const row of items) {
    const item = row.item;
    if (item.type === "dynamic_tool" && /(?:^|[_.:/-])html_render$/.test(item.toolName ?? "") && item.status === "completed") {
      rows.push({key:`visual:${row.sourceThreadId}:${row.sourceItemId}`,kind:"visual",row});
    } else if (
      item.type === "user_message" ||
      item.type === "assistant_message" ||
      item.type === "proposed_plan"
    ) {
      rows.push({ key: `${row.sourceThreadId}:${row.sourceItemId}`, kind: "message", row });
    } else {
      const previous = rows.at(-1);
      if (previous?.kind === "activity") previous.rows.push(row);
      else
        rows.push({
          key: `activity:${row.sourceThreadId}:${row.sourceItemId}`,
          kind: "activity",
          rows: [row],
        });
    }
  }
  return rows;
}

function Activity({ rows }: { rows: ProjectedItem[] }) {
  const session = useDirectChat()!;
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState<Record<string, unknown>>({});
  const [error, setError] = useState<string | null>(null);
  const running = rows.some(({ item }) => ["running", "pending", "waiting"].includes(item.status));
  async function expand() {
    setOpen(!open);
    if (open) return;
    try {
      const result = await Promise.all(
        rows.slice(-20).map(async (row) => {
          const result = await session.thread.rpc.request("orchestration.getTurnItem", {
            threadId: row.sourceThreadId,
            itemId: row.sourceItemId,
          });
          return [row.sourceItemId, result.item] as const;
        }),
      );
      setDetails(Object.fromEntries(result));
    } catch {
      setError("Some activity details are unavailable.");
    }
  }
  return (
    <div className="py-1 text-xs text-muted-foreground">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => void expand()}
        className="flex max-w-full items-center gap-2 rounded-md py-1.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {running ? <Spinner /> : <WrenchIcon className="size-3.5" />}
        <span>
          {running ? "Working" : `${rows.length} ${rows.length === 1 ? "activity" : "activities"}`}
        </span>
        <ChevronRightIcon className={cn("size-3.5", open && "rotate-90")} />
      </button>
      {open && (
        <div className="mt-1 space-y-2 border-l pl-3">
          {rows.map(({ item, sourceItemId }) => (
            <details key={sourceItemId}>
              <summary className="cursor-pointer py-1">
                {item.title || item.type.replaceAll("_", " ")}{" "}
                <span className="text-muted-foreground/70">{item.status}</span>
              </summary>
              <pre className="max-h-80 overflow-auto py-2 font-mono text-xs whitespace-pre-wrap break-words">
                {JSON.stringify(details[sourceItemId] ?? item, null, 2)}
              </pre>
            </details>
          ))}
          {error && <p role="status">{error}</p>}
        </div>
      )}
    </div>
  );
}

function MessageItem({ item }: { item: TurnItem }) {
  const text =
    "text" in item && typeof item.text === "string"
      ? item.text
      : item.type === "proposed_plan"
        ? item.markdown
        : "";
  const attachments =
    "attachments" in item && Array.isArray(item.attachments) ? item.attachments : [];
  const user = item.type === "user_message";
  const streaming = item.type === "assistant_message" && item.streaming;
  const body = (
    <>
      {text && (
        <Markdown
          text={text}
          streaming={streaming}
          messageId={"messageId" in item ? String(item.messageId) : undefined}
        />
      )}
      <div className="flex flex-wrap gap-2">
        {attachments.map((attachment) => (
          <ChatAttachment key={attachment.id} attachment={attachment} />
        ))}
      </div>
    </>
  );
  return (
    <div className={cn("py-3", user && "flex flex-col items-end")} data-chat-message={item.id}>
      {user ? (
        <Bubble align="end" className="max-w-[min(85%,40rem)]">
          <BubbleContent className="rounded-3xl bg-muted px-4 py-3">{body}</BubbleContent>
        </Bubble>
      ) : (
        <div className="min-w-0">{body}</div>
      )}
      {!streaming && text && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Copy message"
          className="mt-2 text-muted-foreground"
          onClick={() => void navigator.clipboard.writeText(text)}
        >
          <CopyIcon />
        </Button>
      )}
    </div>
  );
}

export function DirectTimeline({
  composerInset,
  scrollToEndRef,
  onError,
}: {
  composerInset: number;
  scrollToEndRef: RefObject<((animated?: boolean) => void) | null>;
  onError: (message: string) => void;
}) {
  const session = useDirectChat()!;
  const state = useDirectChatState();
  const [loading, setLoading] = useState(false);
  const { listRef, following, showJump, onScroll, scrollToEnd, pauseFollow, initialScrollOffset } =
    useTimelineFollow(`tot:${session.thread.threadId}`, Boolean(state.projection));
  const rows = useMemo(
    () => directTimelineRows(state.projection?.visibleTurnItems ?? []),
    [state.projection?.visibleTurnItems],
  );
  useEffect(() => {
    scrollToEndRef.current = scrollToEnd;
    return () => {
      scrollToEndRef.current = null;
    };
  }, [scrollToEndRef, scrollToEnd]);
  async function older() {
    const cursor = state.history.cursor;
    if (!cursor || loading) return;
    setLoading(true);
    pauseFollow();
    try {
      const url = `/api/orchestration/threads/${encodeURIComponent(session.thread.threadId)}/history?${new URLSearchParams({ cursor })}`;
      const response = await fetch(url, {
        credentials: "same-origin",
        redirect: "error",
        headers: { "x-t3-orchestration-protocol": "2" },
      });
      if (!response.ok) throw new Error("Earlier messages could not load.");
      const page = await response.json();
      if (!Array.isArray(page.items)) throw new Error("Earlier messages were incomplete.");
      session.thread.prependHistory(cursor, page);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Earlier messages could not load.");
    } finally {
      setLoading(false);
    }
  }
  const pending = state.pending;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" aria-label="Conversation">
      {state.error && (
        <p
          role="status"
          className="absolute top-20 right-4 z-10 rounded-lg border bg-background px-3 py-2 text-xs text-muted-foreground"
        >
          Reconnecting… Your conversation is retained.
        </p>
      )}
      {state.projection ? (
        <LegendList<Row>
          ref={listRef}
          data={rows}
          keyExtractor={(row) => row.key}
          estimatedItemSize={100}
          initialScrollOffset={initialScrollOffset}
          initialScrollAtEnd={initialScrollOffset === undefined}
          maintainScrollAtEnd={following ? MAINTAIN_SCROLL_AT_END : false}
          maintainScrollAtEndThreshold={1}
          maintainVisibleContentPosition={MAINTAIN_VISIBLE_CONTENT_POSITION}
          onScroll={onScroll}
          className="h-full min-h-0 overflow-x-hidden overscroll-y-contain [overflow-anchor:none]"
          ListHeaderComponent={
            <div className="pt-[calc(8rem+var(--tot-safe-top))] pb-3 text-center">
              {state.history.hasMore && (
                <Button variant="ghost" size="sm" disabled={loading} onClick={() => void older()}>
                  {loading ? "Loading…" : "Load earlier messages"}
                </Button>
              )}
            </div>
          }
          renderItem={({ item }) => (
            <div className="mx-auto w-full max-w-[46rem] px-4 sm:px-6">
              {item.kind === "message" ? (
                <MessageItem item={item.row.item} />
              ) : item.kind === "visual" ? (
                <PublishedVisual item={item.row.item} sourceThreadId={item.row.sourceThreadId}/>
              ) : (
                <Activity rows={item.rows} />
              )}
            </div>
          )}
          ListFooterComponent={
            <div className="mx-auto w-full max-w-[46rem] px-4 sm:px-6">
              {pending && (
                <div className="flex justify-end py-3">
                  <Bubble align="end" className="max-w-[85%]">
                    <BubbleContent className="rounded-3xl bg-muted px-4 py-3">
                      <Markdown text={pending.command.text} />
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {pending.phase === "sending"
                          ? "Sending…"
                          : pending.phase === "unconfirmed"
                            ? "Acceptance unconfirmed"
                            : "Sent"}
                      </span>
                    </BubbleContent>
                  </Bubble>
                </div>
              )}
              {activeChatRun(state.projection) && (
                <p
                  role="status"
                  className="flex items-center gap-2 py-3 text-xs text-muted-foreground"
                >
                  <Spinner />
                  Working
                </p>
              )}
              <div style={{ height: composerInset + 12 }} />
            </div>
          }
        />
      ) : (
        <p role="status" className="m-auto text-sm text-muted-foreground">
          Connecting to Tot…
        </p>
      )}
      {showJump && (
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Scroll to end"
          className="absolute right-5 z-20 size-8 rounded-full bg-background shadow-sm after:absolute after:-inset-1.5"
          style={{ bottom: composerInset + 12 }}
          onClick={() => scrollToEnd(true)}
        >
          <ArrowDownIcon className="size-4" />
        </Button>
      )}
    </div>
  );
}
