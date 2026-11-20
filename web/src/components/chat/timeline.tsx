import { MessageTimestamp } from "./message-timestamp";
import {
  directTimelineRows,
  messageContent,
  hasVisibleContent,
  type Row,
} from "@/lib/chat/timeline-rows";
import { refreshPersonas, usePersonas } from "@/lib/act-as";
import { connectionRecovery } from "@/lib/connection-recovery";
import { PersonaIcon, type Persona } from "@/components/act-as";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
  type RefObject,
  type ReactNode,
} from "react";
import { LegendList } from "@legendapp/list/react";
import { ArrowDownIcon, RefreshCwIcon, ReplyIcon, TriangleAlertIcon } from "@/components/icons";
import { CopyButton } from "@/components/copy-button";
import { useDirectChat, useDirectChatSelector, useDirectChatState } from "./chat-context";
import { activeChatRun } from "@/lib/chat/session";
import { usePreferences } from "@/components/preferences";
import { taskMessage } from "@/lib/task-context";
import { groupTotTasks, rememberTotTask, setTotTaskContext } from "@/lib/chat/task-references";
import {
  REPLY_EVENT,
  REPLY_JUMP_EVENT,
  asReplyRecord,
  replyRecord,
  stripReplyLink,
} from "@/lib/chat/reply-context";
import { useWorkSummary } from "@/components/work-summary";
import { useStoreSelector } from "@/state/selectors";
import { taskReference, taskListStatus, taskWorking } from "@/lib/task-presentation";
import { MessageResults, MessageTask } from "./message-extras";
import {
  MessageOutcome,
  EarlierReport,
  useInlineOutcomeTasks,
  useOutcomePreviewIds,
} from "@/components/task-outcome";
import { WorkerFilesCard, WorkerUpdateCard } from "./worker-update";
import { parseTaskReport, workerFiles, workerUpdate } from "@/lib/chat/worker-update";
import { outcomeHosts } from "@/lib/chat/outcome-hosts";
import { resultStacks, type Stack } from "@/lib/chat/result-stacks";
import { Activity, ConversationNotices } from "./activity";
import { ChatAttachment } from "./assets";
import { PublishedVisual } from "./visual";
import { UsageLimitsVisual } from "./usage-visual";
import { isUsageVisualItem } from "@/lib/chat/usage-visual";
import { RoutinesVisual } from "./routine-visual";
import { isRoutineVisualItem } from "@/lib/chat/routine-visual";
import type { Projection, TurnItem } from "@/lib/chat/projection";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { UserMessageRow } from "./user-message";
import { PersonaSetupReply } from "./persona-setup";
import { type PersonaSetup } from "@/lib/persona-setup";
import {
  useTimelineFollow,
  MAINTAIN_SCROLL_AT_END,
  MAINTAIN_SCROLL_AT_END_SMOOTH,
  MAINTAIN_VISIBLE_CONTENT_POSITION,
} from "@/hooks/use-timeline-follow";
import { cn } from "@/lib/utils";
import { WorkerActivity } from "./worker-activity";
import { TotTurn } from "./turn";
import { timelineTurns, turnWork, type TurnMark, type TurnWork } from "@/lib/chat/turns";
import { ImageGeneration } from "./image-generation";
import { RoutineRunCard } from "./routine-run-card";
import { withRoutineRuns } from "@/lib/chat/routine-runs";

const NO_ITEMS: Projection["visibleTurnItems"] = [];
/** A subtle header over a persona reply shown outside a chat turn, such as in the work area. */
function PersonaByline({ id }: { id: string }) {
  const persona = usePersonas().find((item) => item.id === id);
  const shown = persona ?? { id, name: id, icon: null, updatedAt: "" };
  return (
    <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
      <PersonaIcon persona={shown} className="size-4 rounded text-[0.65rem]" />
      <span className="font-medium text-foreground/80">{shown.name}</span>
      <span className="sr-only">Persona reply</span>
    </div>
  );
}

/**
 * A message whose text is only a task reference or reply link, with nothing attached, shows no
 * content. Wake notices that Tot answers with nothing produce these, and each would otherwise
 * reserve a blank padded row, or a bare task chip repeated down the thread.
 */

/** Contentless assistant messages that still carry result cards, which must stay reachable. */
function useResultOnlyMessages(
  items: Projection["visibleTurnItems"],
  claimed: ReadonlySet<string>,
) {
  const joined = useStoreSelector(
    useCallback(
      (state) => {
        const environmentId = state.meta?.coordinator?.session?.environmentId;
        const displays = state.meta?.coordinator?.resultCardDisplays;
        const displaysByWork = new Map(
          [...(displays ?? [])].reverse().map((entry) => [entry.workId, entry]),
        );
        const previews = state.meta?.coordinator?.resultPreviews;
        const ids: string[] = [];
        for (const { item } of items) {
          if (item.type !== "assistant_message" || hasVisibleContent(item)) continue;
          const id = String(item.messageId);
          const workId = state.messageById.get(`tot-chat-message:${environmentId}:${id}`)?.work_id;
          if (!workId) continue;
          const display = displaysByWork.get(workId);
          if (
            display?.pullRequests.length ||
            display?.releases.length ||
            previews?.some(
              (preview) => preview.displayWorkId === workId && !claimed.has(preview.id),
            )
          )
            ids.push(id);
        }
        return ids.join("\n");
      },
      [items, claimed],
    ),
  );
  return useMemo(() => new Set(joined ? joined.split("\n") : []), [joined]);
}

// LegendList estimates an unmeasured row from the running average of its type. One shared type
// would let a few long replies inflate the estimate for one-line activity rows and blank notices.
// Doubling-length buckets keep each average within about 2x of the rows it estimates.
function rowType(row: Row) {
  if (row.kind === "optimistic") {
    const length = stripReplyLink(taskMessage(row.message.command.text).text).length;
    return `message:user_message:${Math.max(0, Math.floor(Math.log2(Math.max(length, 1) / 500)))}`;
  }
  if (row.kind !== "message") return row.kind;
  const length = messageContent(row.row.item).visibleText.length;
  return `message:${row.row.item.type}:${Math.max(0, Math.floor(Math.log2(Math.max(length, 1) / 500)))}`;
}

const NO_OUTCOMES: readonly string[] = [];

const UNSTACKED: Stack = { above: false, below: false };

/** Public message content and the exact task outcome it hosts. */
const MessageItem = memo(function MessageItem({
  item,
  source,
  showResults,
  outcomes,
  setup,
  setupPersona,
  stack = UNSTACKED,
  taskInHeader = false,
  inTurn = false,
}: {
  /** The turn header already shows this message's task. */
  taskInHeader?: boolean;
  /** The message sits under a turn header that already names its speaker. */
  inTurn?: boolean;
  item: Exclude<TurnItem, { type: "user_message" }>;
  source?: Projection["messages"][number];
  showResults: boolean;
  outcomes: readonly string[];
  setup?: PersonaSetup;
  setupPersona?: Persona;
  stack?: Stack;
}) {
  const session = useDirectChat()!;
  const pending = useDirectChatSelector((state) => Boolean(state.pending));
  const { text, visibleText, attachments, personaId } = messageContent(item, source);
  const streaming = item.type === "assistant_message" && item.streaming;
  const update = item.type === "assistant_message" ? workerUpdate(item.messageId, text) : null;
  const resultTask = useStoreSelector((state) =>
    update && item.type === "assistant_message"
      ? state.meta?.workSummary?.items.find((task) => task.chatMessages?.includes(item.messageId))
      : undefined,
  );
  const narrative = resultTask?.resultSummaries?.find(
    (result) => result.messageId === (item.type === "assistant_message" ? item.messageId : null),
  )?.summary;
  const replyToItem = () => {
    if (item.type !== "assistant_message") return;
    if (resultTask)
      window.dispatchEvent(
        new CustomEvent("tot-task-reference", { detail: taskReference(resultTask) }),
      );
    window.dispatchEvent(
      new CustomEvent(REPLY_EVENT, {
        detail: replyRecord({
          environmentId: session.environmentId,
          threadId: session.thread.threadId,
          messageId: item.messageId,
          runId: item.runId,
          ...(personaId ? { personaId } : {}),
          text: narrative ?? update?.result ?? visibleText,
        }),
      }),
    );
  };
  if (update)
    return (
      <div data-chat-message={item.id}>
        <WorkerUpdateCard
          update={update}
          narrative={narrative}
          onReply={replyToItem}
          stack={stack}
          actions={outcomes.map((taskId) => (
            <MessageOutcome key={taskId} taskId={taskId} actionsOnly />
          ))}
        />
        <div className="flex flex-wrap gap-2">
          {attachments.map((attachment) => (
            <ChatAttachment key={attachment.id} attachment={attachment} variant="preview" />
          ))}
        </div>
        {showResults && <MessageResults item={item} />}
        {/* This historical run result is not today's task state. Current task gates stay in
            Tasks and on Tot's own assessed reply, rather than contradicting a finished run. */}
      </div>
    );
  const fileCaption =
    item.type === "assistant_message" ? workerFiles(item.messageId, text, attachments) : null;
  if (fileCaption !== null)
    return (
      <div data-chat-message={item.id}>
        <WorkerFilesCard caption={fileCaption} count={attachments.length}>
          {attachments.map((attachment) => (
            <ChatAttachment key={attachment.id} attachment={attachment} variant="preview" />
          ))}
        </WorkerFilesCard>
        {showResults && <MessageResults item={item} />}
        {outcomes.map((taskId) => (
          <MessageOutcome key={taskId} taskId={taskId} />
        ))}
      </div>
    );
  const report = !streaming ? parseTaskReport(text) : null;
  const body = (
    <MessageItemFragment
      sectionState={{ text, report, visibleText, streaming, item, session, attachments }}
    />
  );
  const foldedReport = Boolean(report);
  return (
    <MessageItemDetails2
      sectionState={{
        personaId,
        item,
        outcomes,
        report,
        text,
        foldedReport,
        setup,
        setupPersona,
        body,
        replyToItem,
        showResults,
        streaming,
        visibleText,
        pending,
        session,
        taskInHeader,
        inTurn,
      }}
    />
  );
});

// Memoized so the jump button and follow state, which change as the reader starts scrolling, do
// not re-render every visible message (and its markdown) in the middle of a touch scroll.
const TimelineRow = memo(
  function TimelineRow({
    row,
    showResults,
    outcomes,
    fullActivity = false,
    stack,
    mark,
    work,
  }: {
    row: Row;
    showResults: boolean;
    outcomes: readonly string[];
    fullActivity?: boolean;
    stack?: Stack;
    mark?: TurnMark;
    work?: TurnWork | null;
  }) {
    return (
      <TimelineRowContent
        sectionState={{ row, showResults, outcomes, stack, fullActivity, mark, work }}
      />
    );
  },
  (previous, next) => {
    if (previous.showResults !== next.showResults || previous.fullActivity !== next.fullActivity)
      return false;
    if (
      previous.work !== next.work ||
      previous.mark?.head !== next.mark?.head ||
      previous.mark?.lead !== next.mark?.lead ||
      previous.mark?.persona !== next.mark?.persona
    )
      return false;
    if (previous.outcomes.join("\n") !== next.outcomes.join("\n")) return false;
    const a = previous.row,
      b = next.row;
    if (a.kind !== b.kind || a.key !== b.key) return false;
    if (a.kind === "optimistic" && b.kind === "optimistic") return a.message === b.message;
    if (a.kind === "routine" && b.kind === "routine")
      return JSON.stringify(a.run) === JSON.stringify(b.run);
    if (a.kind === "message" && b.kind === "message" && a.routine !== b.routine) return false;
    if (a.kind === "image-generation" && b.kind === "image-generation")
      return a.state.status === b.state.status && a.personaName === b.personaName;
    if (a.kind === "activity" && b.kind === "activity")
      return (
        a.rows.length === b.rows.length &&
        a.rows.every((row, index) => row.item === b.rows[index]?.item)
      );
    if (a.kind === "message" && b.kind === "message" && a.source !== b.source) return false;
    if (
      a.kind === "message" &&
      b.kind === "message" &&
      JSON.stringify(a.setup) !== JSON.stringify(b.setup)
    )
      return false;
    if (
      (a.kind === "message" || a.kind === "visual") &&
      (b.kind === "message" || b.kind === "visual")
    )
      return a.row.item === b.row.item && a.row.sourceThreadId === b.row.sourceThreadId;
    return false;
  },
);

/** Held back briefly, as T3 delays its loading status, so a quick cold read never flashes. */
function WorkerHistoryLoading() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 400);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p role="status" className={cn("m-auto text-sm text-muted-foreground", !shown && "opacity-0")}>
      Loading thread history…
    </p>
  );
}

export function DirectTimeline({
  surface = "chat",
  openAtLatest = false,
  emptyState,
  composerInset,
  scrollToEndRef,
  onError,
}: {
  surface?: "chat" | "work-area";
  openAtLatest?: boolean;
  emptyState?: ReactNode;
  composerInset: number;
  scrollToEndRef: RefObject<((animated?: boolean) => void) | null>;
  onError: (message: string) => void;
}) {
  const session = useDirectChat()!;
  const state = useDirectChatState();
  const hydratingShell = useStoreSelector(
    (shell) => surface === "chat" && Boolean(shell.meta?.harnessPending) && !shell.error,
  );
  const [loading, setLoading] = useState(false);
  const [positioned, setPositioned] = useState(false);
  const onListLoad = useCallback(() => setPositioned(true), []);
  const initializing = hydratingShell || !positioned;
  const { animate } = usePreferences();
  const smoothFollow = deriveDirectTimelineSmoothFollow(initializing, animate, state);
  const { listRef, following, showJump, onScroll, scrollToEnd, pauseFollow, initialScrollOffset } =
    useTimelineFollow(
      `tot:${session.thread.threadId}`,
      Boolean(state.projection),
      smoothFollow,
      openAtLatest,
    );
  const items = state.projection?.visibleTurnItems ?? NO_ITEMS;
  const resultOnly = useResultOnlyMessages(items, useOutcomePreviewIds());
  const personas = usePersonas();
  const routineRuns = useStoreSelector((shell) =>
    surface === "chat" ? shell.meta?.routineRuns : undefined,
  );
  const messageById = useStoreSelector((shell) => shell.messageById);
  const rows = useMemo(() => {
    const direct = directTimelineRows(
      items,
      resultOnly,
      state.optimistic,
      state.projection?.messages,
      surface === "work-area",
      personas,
    );
    // Routine executions read as their own cards with exactly their replies beneath them.
    return routineRuns?.length
      ? withRoutineRuns(
          direct,
          routineRuns,
          (id) =>
            messageById.get(`tot-chat-message:${session.environmentId}:${id}`)?.work_id ??
            undefined,
        )
      : direct;
  }, [
    items,
    resultOnly,
    state.optimistic,
    state.projection?.messages,
    surface,
    personas,
    routineRuns,
    messageById,
    session.environmentId,
  ]);
  const refreshedSaves = useRef(new Set<string>());
  const savedSetups = useMemo(
    () =>
      rows
        .flatMap((row) =>
          row.kind === "message" &&
          row.setup?.phase === "saved" &&
          row.setup.savedVersion?.startsWith("receipt:")
            ? [row.setup.savedVersion]
            : [],
        )
        .join("\n"),
    [rows],
  );
  useEffect(() => {
    const unseen = savedSetups
      .split("\n")
      .filter((version) => version && !refreshedSaves.current.has(version));
    if (!unseen.length) return;
    for (const version of unseen) refreshedSaves.current.add(version);
    void refreshPersonas();
  }, [savedSetups]);
  const tasks = useWorkSummary();
  // Resolve task labels before painting the measured rows. Adding them in a passive effect
  // changes message heights immediately after the initial scroll position has been shown.
  useLayoutEffect(() => {
    syncTimelineTaskContext(items, tasks);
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
    const proof = (event: Event) => {
      const messageId = (event as CustomEvent<unknown>).detail;
      if (typeof messageId !== "string") return;
      jump(
        new CustomEvent(REPLY_JUMP_EVENT, {
          detail: replyRecord({
            environmentId: session.environmentId,
            threadId: session.thread.threadId,
            messageId,
            runId: null,
            text: "Review evidence",
          }),
        }),
      );
    };
    window.addEventListener("tot-show-proof", proof);
    return () => {
      window.removeEventListener(REPLY_JUMP_EVENT, jump);
      window.removeEventListener("tot-show-proof", proof);
    };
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
  const outcomeTasks = useInlineOutcomeTasks();
  const showStart = deriveDirectTimelineShowStart(emptyState, state, rows);
  const hosts = useMemo(() => outcomeHosts(rows, outcomeTasks), [rows, outcomeTasks]);
  const stacks = useMemo(() => resultStacks(rows), [rows]);
  const projectionRuns = state.projection?.runs;
  // Tot's own conversation reads as turns; project threads in the work area keep their full log.
  const turns = useMemo(
    () => (surface === "chat" ? timelineTurns(rows, projectionRuns) : null),
    [rows, projectionRuns, surface],
  );
  const works = useMemo(() => {
    const map = new Map<string, TurnWork | null>();
    if (turns)
      for (const [turn, runIds] of turns.runs)
        map.set(turn, turnWork(runIds, items, projectionRuns ?? []));
    return map;
  }, [turns, items, projectionRuns]);
  const renderItem = useCallback(
    ({ item }: { item: Row }) => (
      <TimelineRow
        row={item}
        fullActivity={surface === "work-area"}
        showResults={item.kind === "message" && lastAssistant.get(item.row.item.runId) === item.key}
        outcomes={hosts.get(item.key) ?? NO_OUTCOMES}
        stack={stacks.get(item.key)}
        mark={turns?.marks.get(item.key)}
        work={turns?.marks.get(item.key)?.head ? works.get(item.key) : undefined}
      />
    ),
    [lastAssistant, hosts, stacks, surface, turns, works],
  );
  return (
    // Delegated observation also receives keyboard-generated clicks from the actual buttons.
    // react-doctor-disable-next-line react-doctor/click-events-have-key-events
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      data-timeline-surface={surface}
      aria-label="Conversation"
      aria-busy={initializing && !showStart}
      onClickCapture={(event) => {
        // Opening a result is a reading action. Stop following the bottom before its height
        // changes, so virtualization does not chase the expansion and flash the conversation.
        if (
          (event.target as Element).closest?.(
            '[data-slot="task-outcome"] [data-slot="collapsible-trigger"], [data-result-details], [data-slot="tot-result-card"] [role="tab"], [data-slot="tot-result-card"] button',
          )
        )
          pauseFollow();
      }}
    >
      {state.error && (
        <p
          role="status"
          className="tot-card absolute top-20 right-4 left-4 z-10 mx-auto flex max-w-sm items-start gap-3 p-3.5 text-xs text-muted-foreground shadow-(--tot-shadow-popover)"
        >
          <span aria-hidden className="tot-card-tile size-8 text-(--tot-waiting)">
            <TriangleAlertIcon className="size-4" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <strong className="text-ui font-medium text-foreground">
              {connectionRecovery(state.error).title}
            </strong>
            <span className="leading-relaxed">{connectionRecovery(state.error).detail}</span>
            <Button
              variant="outline"
              size="xs"
              className="mt-1.5 self-start"
              onClick={session.thread.reconnect}
            >
              <RefreshCwIcon data-icon="inline-start" />
              Retry connection
            </Button>
          </span>
        </p>
      )}
      {showStart ? (
        <div
          className="flex min-h-0 flex-1 overflow-y-auto"
          style={{ paddingBottom: composerInset }}
        >
          {emptyState}
        </div>
      ) : state.projection ? (
        <LegendList<Row>
          ref={listRef}
          data={rows}
          keyExtractor={(row) => row.key}
          getItemType={rowType}
          estimatedItemSize={100}
          onLoad={onListLoad}
          initialScrollOffset={initialScrollOffset}
          initialScrollAtEnd={initialScrollOffset === undefined}
          maintainScrollAtEnd={timelineFollowOptions(
            following,
            state.optimistic.length,
            smoothFollow,
          )}
          maintainScrollAtEndThreshold={1}
          maintainVisibleContentPosition={MAINTAIN_VISIBLE_CONTENT_POSITION}
          onScroll={onScroll}
          // Keep measuring while initial task/model metadata arrives; reveal the settled list once.
          className={cn(
            "h-full min-h-0 overflow-x-hidden overscroll-y-contain [overflow-anchor:none]",
            initializing && "invisible",
          )}
          aria-hidden={initializing || undefined}
          inert={initializing}
          ListHeaderComponent={
            <DirectTimelineDetails sectionState={{ surface, state, loading, older }} />
          }
          renderItem={renderItem}
          // The conversation runs behind the floating composer and stays visible around it; the
          // end padding lets the newest message scroll clear above the composer.
          contentContainerStyle={{ paddingBottom: composerInset + 16 }}
        />
      ) : state.error ? null : surface === "work-area" ? (
        <WorkerHistoryLoading />
      ) : (
        <div
          aria-hidden="true"
          className="mx-auto mt-20 grid w-full max-w-[46rem] gap-2 px-5 sm:px-6"
        >
          <span className="h-2 w-2/5 rounded-full bg-muted/60" />
          <span className="h-2 w-1/4 rounded-full bg-muted/60" />
        </div>
      )}
      {surface === "work-area" && <WorkerActivity />}
      {showJump && (
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Scroll to end"
          className="absolute left-1/2 z-20 size-8 -translate-x-1/2 rounded-lg bg-card shadow-sm transition-colors dark:bg-card hover:bg-[color-mix(in_oklab,var(--card),var(--foreground)_6%)] dark:hover:bg-[color-mix(in_oklab,var(--card),var(--foreground)_8%)] after:absolute after:-inset-1.5"
          style={{ bottom: composerInset + 24 }}
          onClick={() => scrollToEnd(true)}
        >
          <ArrowDownIcon className="size-4" />
        </Button>
      )}
    </div>
  );
}

function deriveDirectTimelineShowStart(
  emptyState: ReactNode,
  state: import("@/lib/chat/session").ChatSessionState,
  rows: Row[],
): boolean {
  return Boolean(
    emptyState &&
    state.projection &&
    rows.length === 0 &&
    state.projection.messages.length === 0 &&
    state.projection.runs.length === 0 &&
    !state.history.hasMore &&
    !state.error,
  );
}

function deriveDirectTimelineSmoothFollow(
  initializing: boolean,
  animate: boolean,
  state: import("@/lib/chat/session").ChatSessionState,
): boolean {
  return !initializing && animate && Boolean(activeChatRun(state.projection));
}

function DirectTimelineDetails({
  sectionState,
}: {
  sectionState: {
    surface: Parameters<typeof DirectTimeline>[0]["surface"];
    state: ReturnType<typeof useDirectChatState>;
    loading: boolean;
    older: () => Promise<void>;
  };
}) {
  const { surface, state, loading, older } = sectionState;
  return (
    <div
      className={cn(
        "pb-3 text-center",
        surface === "chat" ? "pt-[var(--tot-chat-top,calc(8rem+var(--tot-safe-top)))]" : "pt-3",
      )}
    >
      {state.history.hasMore && (
        <Button variant="ghost" size="sm" disabled={loading} onClick={() => void older()}>
          {loading ? "Loading…" : "Load earlier messages"}
        </Button>
      )}
    </div>
  );
}

function MessageItemDetails({
  sectionState,
}: {
  sectionState: {
    streaming: boolean;
    visibleText: ReturnType<typeof messageContent>["visibleText"];
    item: Parameters<typeof MessageItem>[0]["item"];
    pending: boolean;
    session: NonNullable<ReturnType<typeof useDirectChat>>;
  };
}) {
  const { streaming, visibleText, item, pending, session } = sectionState;
  return (
    <div
      className={cn(
        "mt-2 flex h-6 items-center gap-1 opacity-0 transition-opacity duration-150 motion-reduce:transition-none",
        streaming
          ? "pointer-events-none"
          : "group-hover/message:opacity-100 group-focus-within/message:opacity-100 [@media(hover:none)]:opacity-100",
      )}
      aria-hidden={streaming || undefined}
      inert={streaming}
    >
      <CopyButton text={visibleText} className="text-muted-foreground" />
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
      <MessageTimestamp at={item.updatedAt ?? item.startedAt} />
    </div>
  );
}

function MessageItemFragment({
  sectionState,
}: {
  sectionState: {
    text: ReturnType<typeof messageContent>["text"];
    report: import("@/lib/chat/worker-update").TaskReport | null;
    visibleText: ReturnType<typeof messageContent>["visibleText"];
    streaming: boolean;
    item: Parameters<typeof MessageItem>[0]["item"];
    session: NonNullable<ReturnType<typeof useDirectChat>>;
    attachments: ReturnType<typeof messageContent>["attachments"];
  };
}) {
  const { text, report, visibleText, streaming, item, session, attachments } = sectionState;
  return (
    <>
      {text && (
        <Markdown
          text={report?.body ?? visibleText}
          className={report ? "text-xs leading-relaxed" : undefined}
          streaming={streaming}
          resultCards={item.type === "assistant_message"}
          inlineImageLinks={item.type === "assistant_message"}
          messageId={
            "messageId" in item
              ? `tot-chat-message:${session.environmentId}:${String(item.messageId)}`
              : undefined
          }
        />
      )}
      <div className="flex flex-wrap gap-2">
        {attachments.map((attachment) => (
          <ChatAttachment key={attachment.id} attachment={attachment} variant="preview" />
        ))}
      </div>
    </>
  );
}

function TimelineRowContent({ sectionState }: { sectionState: Parameters<typeof TimelineRow>[0] }) {
  const { row, showResults, outcomes, stack, fullActivity, mark, work } = sectionState;
  const headTask =
    mark?.head &&
    row.kind === "message" && !row.routine &&
    row.row.item.type === "assistant_message" &&
    !outcomes.length ? (
      <MessageTask
        item={row.row.item}
        text={messageContent(row.row.item, row.source).text}
        className="mb-0 min-w-0"
      />
    ) : undefined;
  let content: ReactNode;
  switch (row.kind) {
    case "optimistic":
      content = (
        <UserMessageRow
          messageId={row.message.command.messageId}
          text={row.message.command.text}
          attachments={row.message.command.attachments}
          phase={row.message.phase}
          localAttachments={row.message.localAttachments}
          context={row.message.command.context}
        />
      );
      break;
    case "message":
      content =
        row.row.item.type === "user_message" ? (
          <UserMessageRow
            messageId={row.row.item.messageId}
            text={row.row.item.text}
            attachments={messageContent(row.row.item, row.source).attachments}
            item={row.row.item}
            context={row.source?.context}
          />
        ) : (
          <MessageItem
            item={row.row.item}
            source={row.source}
            showResults={showResults}
            outcomes={outcomes}
            setup={row.setup}
            setupPersona={row.setupPersona}
            stack={stack}
            taskInHeader={Boolean(headTask || row.routine)}
            inTurn={Boolean(mark)}
          />
        );
      break;
    case "visual":
      content = isUsageVisualItem(row.row.item) ? (
        <UsageLimitsVisual item={row.row.item} sourceThreadId={row.row.sourceThreadId} />
      ) : isRoutineVisualItem(row.row.item) ? (
        <RoutinesVisual item={row.row.item} sourceThreadId={row.row.sourceThreadId} />
      ) : (
        <PublishedVisual item={row.row.item} sourceThreadId={row.row.sourceThreadId} />
      );
      break;
    case "image-generation":
      content = <ImageGeneration state={row.state} personaName={row.personaName} />;
      break;
    case "routine":
      content = <RoutineRunCard run={row.run} />;
      break;
    case "activity":
      content = fullActivity ? (
        <Activity rows={row.rows} />
      ) : (
        <ConversationNotices rows={row.rows} />
      );
      break;
  }
  return (
    <div className="tot-thread-content-lane">
      {mark ? (
        <TotTurn mark={mark} work={work} task={headTask}>
          {/* A short "I'll look into it" before the real reply reads as a quiet first line. */}
          <div
            className={cn(
              mark.lead &&
                "[&_.tot-chat-markdown]:text-ui [&_.tot-chat-markdown]:text-muted-foreground",
            )}
          >
            {content}
          </div>
        </TotTurn>
      ) : (
        content
      )}
    </div>
  );
}

function MessageItemPersonaSetupReply({
  sectionState,
}: {
  sectionState: {
    foldedReport: boolean;
    setup: Parameters<typeof MessageItem>[0]["setup"];
    personaId: ReturnType<typeof messageContent>["personaId"];
    setupPersona: Parameters<typeof MessageItem>[0]["setupPersona"];
    body: import("react").JSX.Element;
  };
}) {
  const { foldedReport, setup, personaId, setupPersona, body } = sectionState;
  return (
    !foldedReport &&
    (setup && !personaId ? (
      <PersonaSetupReply setup={setup} persona={setupPersona}>
        {body}
      </PersonaSetupReply>
    ) : (
      <div className="min-w-0">{body}</div>
    ))
  );
}

function syncTimelineTaskContext(
  items: Projection["visibleTurnItems"],
  tasks: ReturnType<typeof useWorkSummary>,
) {
  setTotTaskContext(
    tasks
      .filter((task) => task.chatRuns?.length)
      .map((task) => ({
        reference: taskReference(task),
        runs: task.chatRuns!,
        status: taskListStatus(task).state,
        working: taskWorking(task),
        label: taskListStatus(task).label,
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
  groupTotTasks(
    items.flatMap(({ item }) =>
      item.type === "user_message" || item.type === "assistant_message"
        ? [{ id: item.messageId, runId: item.runId, text: item.text }]
        : [],
    ),
  );
}

function timelineFollowOptions(following: boolean, optimisticCount: number, smooth: boolean) {
  if (!following || optimisticCount !== 0) return false;
  return smooth ? MAINTAIN_SCROLL_AT_END_SMOOTH : MAINTAIN_SCROLL_AT_END;
}

function MessageItemDetails2({
  sectionState,
}: {
  sectionState: {
    personaId: ReturnType<typeof messageContent>["personaId"];
    item: Parameters<typeof MessageItem>[0]["item"];
    outcomes: Parameters<typeof MessageItem>[0]["outcomes"];
    report: ReturnType<typeof parseTaskReport>;
    text: ReturnType<typeof messageContent>["text"];
    foldedReport: boolean;
    setup: Parameters<typeof MessageItem>[0]["setup"];
    setupPersona: Parameters<typeof MessageItem>[0]["setupPersona"];
    body: import("react").JSX.Element;
    replyToItem: () => void;
    showResults: Parameters<typeof MessageItem>[0]["showResults"];
    streaming: boolean;
    visibleText: ReturnType<typeof messageContent>["visibleText"];
    pending: boolean;
    session: NonNullable<ReturnType<typeof useDirectChat>>;
    taskInHeader: boolean;
    inTurn: boolean;
  };
}) {
  const {
    taskInHeader,
    inTurn,
    personaId,
    item,
    outcomes,
    report,
    text,
    foldedReport,
    setup,
    setupPersona,
    body,
    replyToItem,
    showResults,
    streaming,
    visibleText,
    pending,
    session,
  } = sectionState;
  return (
    <div
      className={cn("group/message pt-3", personaId && !inTurn && "border-l border-border pl-4")}
      data-chat-message={item.id}
    >
      {!taskInHeader && !outcomes.length && !report && <MessageTask item={item} text={text} />}
      {personaId && !inTurn && <PersonaByline id={personaId} />}
      {
        <MessageItemPersonaSetupReply
          sectionState={{ foldedReport, setup, personaId, setupPersona, body }}
        />
      }
      {report && !outcomes.length && (
        <EarlierReport report={report} runId={item.runId} onReply={replyToItem}>
          {body}
        </EarlierReport>
      )}
      {showResults && !streaming && <MessageResults item={item} />}
      {!streaming &&
        outcomes.map((taskId, index) => (
          <MessageOutcome key={taskId} taskId={taskId}>
            {foldedReport && index === 0 ? body : undefined}
          </MessageOutcome>
        ))}
      {/* Copy and Reply sit once under a reply; an earlier message in the same run (its
          acknowledgement) would otherwise reserve an empty row between the two. */}
      {visibleText && (item.type !== "assistant_message" || showResults) && (
        <MessageItemDetails sectionState={{ streaming, visibleText, item, pending, session }} />
      )}
    </div>
  );
}
