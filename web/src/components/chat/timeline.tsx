import { memo, useCallback, useEffect, useMemo, useState, type RefObject } from "react";
import { LegendList } from "@legendapp/list/react";
import { ArrowDownIcon, CopyIcon, ReplyIcon } from "lucide-react";
import { useDirectChat, useDirectChatState } from "./chat-context";
import { chatWorking, type PendingMessage } from "@/lib/chat/session";
import { taskMessage } from "@/lib/task-context";
import { rememberTotTask, setTotTaskContext } from "@/lib/chat/task-references";
import {
  REPLY_EVENT,
  REPLY_JUMP_EVENT,
  asReplyRecord,
  replyRecord,
  stripReplyLink,
} from "@/lib/chat/reply-context";
import { useWorkSummary } from "@/components/work-summary";
import { useStoreSelector, useTotWorking } from "@/state/selectors";
import { taskReference, taskStatus, taskWorking } from "@/lib/task-presentation";
import { MessageResults, MessageTask } from "./message-extras";
import { SubagentActivity } from "./subagent";
import type { ChatSubagent } from "../../../../src/chat/contracts.ts";
import { Activity, isActivityItem } from "./activity";
import { ChatAttachment } from "./assets";
import { PublishedVisual } from "./visual";
import type { Projection, TurnItem } from "@/lib/chat/projection";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { usePreferences } from "@/components/preferences";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import {
  useTimelineFollow,
  MAINTAIN_SCROLL_AT_END,
  MAINTAIN_VISIBLE_CONTENT_POSITION,
} from "@/hooks/use-timeline-follow";
import { cn } from "@/lib/utils";

const NO_ITEMS: Projection["visibleTurnItems"] = [];
type ProjectedItem = Projection["visibleTurnItems"][number];
type Row =
  | { key: string; kind: "optimistic"; message: PendingMessage }
  | { key: string; kind: "subagent"; row: ProjectedItem; child?: ChatSubagent }
  | { key: string; kind: "visual"; row: ProjectedItem }
  | { key: string; kind: "message"; row: ProjectedItem }
  | { key: string; kind: "activity"; rows: ProjectedItem[] };

/** Shimmers while animation is on; plain muted text when it is off or reduced. */
function WorkingLabel() {
  const { animate, reducedMotion } = usePreferences();
  return <span className={cn(animate && !reducedMotion && "shimmer")}>Tot is working</span>;
}

function messageContent(item: TurnItem) {
  const text =
    "text" in item && typeof item.text === "string"
      ? item.text
      : item.type === "proposed_plan"
        ? item.markdown
        : "";
  const attachments =
    "attachments" in item && Array.isArray(item.attachments) ? item.attachments : [];
  return { text, visibleText: stripReplyLink(taskMessage(text).text), attachments };
}

/**
 * A message whose text is only a task reference or reply link, with nothing attached, shows no
 * content. Wake notices that Tot answers with nothing produce these, and each would otherwise
 * reserve a blank padded row, or a bare task chip repeated down the thread.
 */
function hasVisibleContent(item: TurnItem) {
  const { visibleText, attachments } = messageContent(item);
  return visibleText.trim() !== "" || attachments.length > 0;
}

/** Contentless assistant messages that still carry result cards, which must stay reachable. */
function useResultOnlyMessages(items: Projection["visibleTurnItems"]) {
  const joined = useStoreSelector(
    useCallback(
      (state) => {
        const environmentId = state.meta?.coordinator?.session?.environmentId;
        const displays = state.meta?.coordinator?.resultCardDisplays;
        const previews = state.meta?.coordinator?.resultPreviews;
        const ids: string[] = [];
        for (const { item } of items) {
          if (item.type !== "assistant_message" || hasVisibleContent(item)) continue;
          const id = String(item.messageId);
          const workId = state.messageById.get(`tot-chat-message:${environmentId}:${id}`)?.work_id;
          if (!workId) continue;
          const display = displays?.find((entry) => entry.workId === workId);
          if (
            display?.pullRequests.length ||
            display?.releases.length ||
            previews?.some((preview) => preview.displayWorkId === workId)
          )
            ids.push(id);
        }
        return ids.join("\n");
      },
      [items],
    ),
  );
  return useMemo(() => new Set(joined ? joined.split("\n") : []), [joined]);
}

export function directTimelineRows(
  items: Projection["visibleTurnItems"],
  resultOnly: ReadonlySet<string> = new Set(),
  children: ChatSubagent[] = [],
): Row[] {
  const rows: Row[] = [];
  for (const row of items) {
    const item = row.item;
    if (
      item.type === "dynamic_tool" &&
      /(?:^|[_.:/-])html_render$/.test(item.toolName ?? "") &&
      item.status === "completed"
    ) {
      rows.push({ key: `visual:${row.sourceThreadId}:${row.sourceItemId}`, kind: "visual", row });
    } else if (
      item.type === "user_message" ||
      item.type === "assistant_message" ||
      item.type === "proposed_plan"
    ) {
      if (
        hasVisibleContent(item) ||
        (item.type === "assistant_message" && resultOnly.has(String(item.messageId)))
      )
        rows.push({
          key:
            item.type === "user_message"
              ? `user:${item.messageId}`
              : `${row.sourceThreadId}:${row.sourceItemId}`,
          kind: "message",
          row,
        });
    } else if (item.type === "subagent") {
      rows.push({
        key: `subagent:${row.sourceThreadId}:${item.subagentId}`,
        kind: "subagent",
        row,
        child: children.find((child) => child.id === item.subagentId),
      });
    } else if (isActivityItem(item)) {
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

// LegendList estimates an unmeasured row from the running average of its type. One shared type
// would let a few long replies inflate the estimate for one-line activity rows and blank notices.
// Doubling-length buckets keep each average within about 2x of the rows it estimates.
function rowType(row: Row) {
  if (row.kind === "optimistic") return "message:user_message:0";
  if (row.kind !== "message") return row.kind;
  const length = messageContent(row.row.item).visibleText.length;
  return `message:${row.row.item.type}:${Math.max(0, Math.floor(Math.log2(Math.max(length, 1) / 500)))}`;
}

function MessageItem({ item, showResults }: { item: TurnItem; showResults: boolean }) {
  const session = useDirectChat()!;
  const { pending } = useDirectChatState();
  const { text, visibleText, attachments } = messageContent(item);
  const user = item.type === "user_message";
  const streaming = item.type === "assistant_message" && item.streaming;
  const body = (
    <>
      {text && (
        <Markdown
          text={visibleText}
          streaming={streaming}
          messageId={
            "messageId" in item
              ? `tot-chat-message:${session.environmentId}:${String(item.messageId)}`
              : undefined
          }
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
      <MessageTask item={item} text={text} />
      {user ? (
        <Bubble variant="muted" align="end" className="max-w-[min(85%,40rem)]">
          <BubbleContent className="rounded-3xl bg-muted px-4 py-3">{body}</BubbleContent>
        </Bubble>
      ) : (
        <div className="min-w-0">{body}</div>
      )}
      {showResults && !user && !streaming && <MessageResults item={item} />}
      {!streaming && visibleText && (
        <div className="mt-2 flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Copy message"
            className="text-muted-foreground"
            onClick={() => void navigator.clipboard.writeText(visibleText)}
          >
            <CopyIcon />
          </Button>
          {item.type === "assistant_message" && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Reply to message"
              title="Reply"
              className="text-muted-foreground"
              disabled={Boolean(pending)}
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent(REPLY_EVENT, {
                    detail: replyRecord({
                      environmentId: session.environmentId,
                      threadId: session.thread.threadId,
                      messageId: item.messageId,
                      runId: item.runId,
                      text: visibleText,
                    }),
                  }),
                )
              }
            >
              <ReplyIcon />
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// Memoized so the jump button and follow state, which change as the reader starts scrolling, do
// not re-render every visible message (and its markdown) in the middle of a touch scroll.
const TimelineRow = memo(function TimelineRow({
  row,
  showResults,
}: {
  row: Row;
  showResults: boolean;
}) {
  return (
    <div className="mx-auto w-full max-w-[46rem] px-4 sm:px-6">
      {row.kind === "subagent" && row.row.item.type === "subagent" ? (
        <SubagentActivity item={row.row.item} child={row.child} />
      ) : row.kind === "optimistic" ? (
        <div className="flex justify-end py-3">
          <Bubble variant="muted" align="end" className="max-w-[85%]">
            <BubbleContent className="rounded-3xl bg-muted px-4 py-3">
              {row.message.command.attachments.map((attachment) => (
                <ChatAttachment key={attachment.id} attachment={attachment} />
              ))}
              <Markdown text={stripReplyLink(taskMessage(row.message.command.text).text)} />
              {row.message.phase === "unconfirmed" && (
                <span role="status" className="mt-1 block text-xs text-muted-foreground">
                  Acceptance unconfirmed
                </span>
              )}
            </BubbleContent>
          </Bubble>
        </div>
      ) : row.kind === "message" ? (
        <MessageItem item={row.row.item} showResults={showResults} />
      ) : row.kind === "visual" ? (
        <PublishedVisual item={row.row.item} sourceThreadId={row.row.sourceThreadId} />
      ) : (
        row.kind === "activity" && <Activity rows={row.rows} />
      )}
    </div>
  );
});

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
  const serverWorking = useTotWorking();
  const working = serverWorking || chatWorking(state);
  const [loading, setLoading] = useState(false);
  const { listRef, following, showJump, onScroll, scrollToEnd, pauseFollow, initialScrollOffset } =
    useTimelineFollow(`tot:${session.thread.threadId}`, Boolean(state.projection));
  const items = state.projection?.visibleTurnItems ?? NO_ITEMS;
  const resultOnly = useResultOnlyMessages(items);
  const children = state.projection?.subagents ?? [];
  const rows = useMemo(
    () => [
      ...directTimelineRows(items, resultOnly, children),
      ...state.optimistic.map((message): Row => ({
        key: `user:${message.command.messageId}`,
        kind: "optimistic",
        message,
      })),
    ],
    [items, resultOnly, children, state.optimistic],
  );
  const tasks = useWorkSummary();
  useEffect(() => {
    setTotTaskContext(
      tasks
        .filter((task) => task.chatRuns?.length)
        .map((task) => ({
          reference: taskReference(task),
          runs: task.chatRuns!,
          status: taskStatus(task),
          working: taskWorking(task),
          label: task.label,
        })),
    );
    // Read every message, including ones the timeline hides: a task reference can arrive on a
    // message with no visible text and still name the task its run's replies belong to.
    for (const { item } of items)
      if (item.type === "user_message" || item.type === "assistant_message")
        rememberTotTask({
          id: item.messageId,
          runId: item.runId,
          role: item.type === "user_message" ? "user" : "assistant",
          text: item.text,
        });
  }, [items, tasks]);
  const lastAssistant = useMemo(
    () =>
      new Map(
        rows.flatMap((row) =>
          row.kind === "message" && row.row.item.type === "assistant_message"
            ? [[row.row.item.runId, row.key] as const]
            : [],
        ),
      ),
    [rows],
  );
  useEffect(() => {
    scrollToEndRef.current = scrollToEnd;
    return () => {
      scrollToEndRef.current = null;
    };
  }, [scrollToEndRef, scrollToEnd]);
  useEffect(() => {
    const jump = (event: Event) => {
      const reply = asReplyRecord((event as CustomEvent).detail);
      if (
        !reply ||
        reply.payload.environmentId !== session.environmentId ||
        reply.payload.threadId !== session.thread.threadId
      )
        return;
      const index = rows.findIndex(
        (row) =>
          row.kind === "message" &&
          row.row.item.type === "assistant_message" &&
          row.row.item.messageId === reply.payload.messageId,
      );
      if (index < 0) {
        onError(
          "The original message is outside the loaded history. Load earlier messages to find it.",
        );
        return;
      }
      pauseFollow();
      void Promise.resolve(
        listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.3 }),
      ).catch(() => onError("The original message could not be shown."));
    };
    window.addEventListener(REPLY_JUMP_EVENT, jump);
    return () => window.removeEventListener(REPLY_JUMP_EVENT, jump);
  }, [session, rows, listRef, pauseFollow, onError]);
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
  const renderItem = useCallback(
    ({ item }: { item: Row }) => (
      <TimelineRow
        row={item}
        showResults={item.kind === "message" && lastAssistant.get(item.row.item.runId) === item.key}
      />
    ),
    [lastAssistant],
  );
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
          getItemType={rowType}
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
          renderItem={renderItem}
          ListFooterComponent={
            <div className="mx-auto w-full max-w-[46rem] px-4 sm:px-6">
              <div
                role="status"
                className="flex h-10 items-center gap-2 text-xs text-muted-foreground"
              >
                {working && (
                  <>
                    <Spinner />
                    <WorkingLabel />
                  </>
                )}
              </div>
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
          className="absolute left-1/2 z-20 size-8 -translate-x-1/2 rounded-full bg-card shadow-sm transition-colors hover:bg-muted dark:bg-card dark:hover:bg-muted after:absolute after:-inset-1.5"
          style={{ bottom: composerInset + 24 }}
          onClick={() => scrollToEnd(true)}
        >
          <ArrowDownIcon className="size-4" />
        </Button>
      )}
    </div>
  );
}
