import { MessageTimestamp } from "./message-timestamp";
import {
  directTimelineRows,
  messageContent,
  hasVisibleContent,
  type Row,
} from "@/lib/chat/timeline-rows";
import { refreshPersonas, usePersonas } from "@/lib/act-as";
import { connectionRecovery } from "@/lib/connection-recovery";
import { type Persona } from "@/components/act-as";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useRef,
  type CSSProperties,
  type RefObject,
  type ReactNode,
} from "react";
import { LegendList } from "@legendapp/list/react";
import { ArrowDownIcon, RefreshCwIcon, ReplyIcon, TriangleAlertIcon } from "@/components/icons";
import { CopyButton } from "@/components/copy-button";
import { useDirectChat, useDirectChatState } from "./chat-context";
import { activeChatRun } from "@/lib/chat/session";
import type { TimelineEcho } from "@/lib/chat/timeline-order";
import { usePreferences } from "@/components/preferences";
import { taskMessage } from "@/lib/task-context";
import {
  REPLY_EVENT,
  REPLY_JUMP_EVENT,
  asReplyRecord,
  replyRecord,
  stripReplyLink,
} from "@/lib/chat/reply-context";
import { useStoreSelector } from "@/state/selectors";
import { useTotStore } from "@/state/tot-store";
import { desktopBridge } from "@/lib/workbench-bridge";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { MessageResults } from "./message-extras";
import { EarlierReport } from "@/components/task-outcome";
import { projectWorkerDetails } from "../../../../src/shared/project-worker-details";
import { ProjectWorkerDetails, WorkerFilesCard, WorkerUpdateCard } from "./worker-update";
import { parseTaskReport, workerFiles, workerUpdate } from "@/lib/chat/worker-update";
import { resultStacks, type Stack } from "@/lib/chat/result-stacks";
import { Activity, ConversationNotices } from "./activity";
import { ChatAttachment } from "./assets";
import { FileCard } from "./file-preview";
import { inlineGeneratedImageAttachments } from "@/lib/chat/image-links";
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
import { PersonaSpeaker, TotTurn } from "./turn";
import { timelineTurns, indexTurnWork, type TurnMark, type TurnWork } from "@/lib/chat/turns";
import { ImageGeneration } from "./image-generation";
import { RoutineRunCard } from "./routine-run-card";
import { WorktreeCleanupCards } from "./worktree-cleanup-card";
import { withRoutineRuns } from "@/lib/chat/routine-runs";

const NO_ITEMS: Projection["visibleTurnItems"] = [];
const NO_INLINE: ReadonlySet<string> = new Set();
/**
 * A message whose text is only a task reference or reply link, with nothing attached, shows no
 * content. Wake notices that Tot answers with nothing produce these, and each would otherwise
 * reserve a blank padded row, or a bare task chip repeated down the thread.
 */

/** Contentless assistant messages that still carry result cards, which must stay reachable. */
function useResultOnlyMessages(
  items: Projection["visibleTurnItems"],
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

const UNSTACKED: Stack = { above: false, below: false };

type TimelineEntry = {
  key: string;
  row: Row;
  fullActivity: boolean;
  currentActivity: boolean;
  showResults: boolean;
  showResultCards: boolean;
  pending: boolean;
  stack?: Stack;
  mark?: TurnMark;
  work?: TurnWork | null;
};

const entryKey = (entry: TimelineEntry) => entry.key;
const entryType = (entry: TimelineEntry) => rowType(entry.row);
const renderTimelineEntry = ({ item }: { item: TimelineEntry }) => (
  <TimelineRow
    row={item.row}
    fullActivity={item.fullActivity}
    currentActivity={item.currentActivity}
    showResults={item.showResults}
    showResultCards={item.showResultCards}
    pending={item.pending}
    stack={item.stack}
    mark={item.mark}
    work={item.work}
  />
);

function sameTurnWork(a: TurnWork | null | undefined, b: TurnWork | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.elapsedMs === b.elapsedMs &&
    a.at === b.at &&
    a.running === b.running &&
    a.failedRuns === b.failedRuns &&
    a.counts.commands === b.counts.commands &&
    a.counts.files === b.counts.files &&
    a.counts.searches === b.counts.searches &&
    a.counts.tools === b.counts.tools
  );
}

function sameStack(a: Stack | undefined, b: Stack | undefined): boolean {
  return a === b || (a?.above === b?.above && a?.below === b?.below);
}

function sameRow(a: Row, b: Row): boolean {
  if (a === b) return true;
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
    a.setup !== b.setup &&
    JSON.stringify(a.setup) !== JSON.stringify(b.setup)
  )
    return false;
  if (
    (a.kind === "message" || a.kind === "visual") &&
    (b.kind === "message" || b.kind === "visual")
  )
    return a.row.item === b.row.item && a.row.sourceThreadId === b.row.sourceThreadId;
  return false;
}

function sameTimelineEntry(a: TimelineEntry, b: TimelineEntry): boolean {
  return (
    a.showResults === b.showResults &&
    a.showResultCards === b.showResultCards &&
    a.fullActivity === b.fullActivity &&
    a.currentActivity === b.currentActivity &&
    a.pending === b.pending &&
    sameStack(a.stack, b.stack) &&
    sameTurnWork(a.work, b.work) &&
    a.mark?.head === b.mark?.head &&
    a.mark?.lead === b.mark?.lead &&
    a.mark?.persona === b.mark?.persona &&
    sameRow(a.row, b.row)
  );
}

function WorkerUpdateItem({
  item,
  update,
  attachments,
  showResults,
  stack,
  onReply,
}: {
  item: Extract<TurnItem, { type: "assistant_message" }>;
  update: NonNullable<ReturnType<typeof workerUpdate>>;
  attachments: ReturnType<typeof messageContent>["attachments"];
  showResults: boolean;
  stack: Stack;
  onReply: () => void;
}) {
  // A worker result opens the exact thread run that produced it.
  const resultRun = useStoreSelector((state) =>
    state.meta?.coordinator?.workerResults?.find((link) => link.messageId === item.messageId),
  );
  const navigation = useContext(LocalNavigationContext);
  return (
    <div data-chat-message={item.id}>
      <WorkerUpdateCard
        update={update}
        onReply={onReply}
        onOpenThread={
          resultRun && navigation
            ? () => navigation.thread(resultRun.threadId, resultRun.environmentId)
            : undefined
        }
        stack={stack}
      />
      <div className="flex flex-wrap gap-2">
        {attachments.map((attachment) => (
          <ChatAttachment key={attachment.id} attachment={attachment} variant="preview" />
        ))}
      </div>
      {showResults && <MessageResults item={item} />}
    </div>
  );
}

/** Public message content, including a worker result card for its exact thread run. */
const MessageItem = memo(function MessageItem({
  item,
  source,
  showResults,
  showResultCards = showResults,
  pending = false,
  setup,
  setupPersona,
  stack = UNSTACKED,
  inTurn = false,
}: {
  /** The message sits under a turn header that already names its speaker. */
  inTurn?: boolean;
  item: Exclude<TurnItem, { type: "user_message" }>;
  source?: Projection["messages"][number];
  showResults: boolean;
  showResultCards?: boolean;
  pending?: boolean;
  setup?: PersonaSetup;
  setupPersona?: Persona;
  stack?: Stack;
}) {
  const session = useDirectChat()!;
  const { text, visibleText, attachments, personaId } = messageContent(item, source);
  const streaming = item.type === "assistant_message" && item.streaming;
  const update = item.type === "assistant_message" ? workerUpdate(item.messageId, text) : null;
  const replyToItem = () => {
    if (item.type !== "assistant_message") return;
    window.dispatchEvent(
      new CustomEvent(REPLY_EVENT, {
        detail: replyRecord({
          environmentId: session.environmentId,
          threadId: session.thread.threadId,
          messageId: item.messageId,
          runId: item.runId,
          ...(personaId ? { personaId } : {}),
          text: update?.result ?? visibleText,
        }),
      }),
    );
  };
  if (update && item.type === "assistant_message")
    return (
      <WorkerUpdateItem
        item={item}
        update={update}
        attachments={attachments}
        showResults={showResultCards}
        stack={stack}
        onReply={replyToItem}
      />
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
        {showResultCards && <MessageResults item={item} />}
      </div>
    );
  const report = !streaming ? parseTaskReport(text) : null;
  const body = (
    <>
      <MessageItemFragment
        sectionState={{ text, report, visibleText, streaming, item, session, attachments }}
      />
      {personaId && item.type === "assistant_message" && (
        <>
          <ProjectWorkerDetails reports={projectWorkerDetails(source)} />
          <WorktreeCleanupCards messageId={item.messageId} />
        </>
      )}
    </>
  );
  const foldedReport = Boolean(report);
  return (
    <MessageItemDetails2
      sectionState={{
        personaId,
        item,
        report,
        foldedReport,
        setup,
        setupPersona,
        body,
        replyToItem,
        showResults,
        showResultCards,
        streaming,
        visibleText,
        pending,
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
    showResultCards = showResults,
    pending = false,
    fullActivity = false,
    currentActivity = false,
    stack,
    mark,
    work,
  }: {
    row: Row;
    showResults: boolean;
    showResultCards?: boolean;
    pending?: boolean;
    fullActivity?: boolean;
    currentActivity?: boolean;
    stack?: Stack;
    mark?: TurnMark;
    work?: TurnWork | null;
  }) {
    return (
      <TimelineRowContent
        sectionState={{
          row,
          showResults,
          showResultCards,
          pending,
          stack,
          fullActivity,
          currentActivity,
          mark,
          work,
        }}
      />
    );
  },
  (previous, next) =>
    previous.showResults === next.showResults &&
    previous.showResultCards === next.showResultCards &&
    previous.pending === next.pending &&
    previous.fullActivity === next.fullActivity &&
    previous.currentActivity === next.currentActivity &&
    sameStack(previous.stack, next.stack) &&
    sameTurnWork(previous.work, next.work) &&
    previous.mark?.head === next.mark?.head &&
    previous.mark?.lead === next.mark?.lead &&
    previous.mark?.persona === next.mark?.persona &&
    sameRow(previous.row, next.row),
);

/** Held back briefly, as T3 delays its loading status, so a quick cold read never flashes. */
function HistoryLoading({
  label,
  className,
  style,
}: {
  label: string;
  className?: string;
  style?: CSSProperties;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 400);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p
      role="status"
      className={cn("m-auto text-sm text-muted-foreground", !shown && "opacity-0", className)}
      style={style}
    >
      {label}
    </p>
  );
}

export function DirectTimeline({
  surface = "chat",
  openAtLatest = false,
  emptyState,
  outgoing,
  composerInset,
  scrollToEndRef,
  onError,
}: {
  surface?: "chat" | "work-area";
  openAtLatest?: boolean;
  emptyState?: ReactNode;
  outgoing?: readonly TimelineEcho[];
  composerInset: number;
  scrollToEndRef: RefObject<((animated?: boolean) => void) | null>;
  onError: (message: string) => void;
}) {
  const session = useDirectChat()!;
  const store = useTotStore();
  const state = useDirectChatState();
  const hydratingShell = useStoreSelector(
    (shell) => surface === "chat" && Boolean(shell.meta?.harnessPending) && !shell.error,
  );
  const [loading, setLoading] = useState(false);
  const [positioned, setPositioned] = useState(false);
  const onListLoad = useCallback(() => setPositioned(true), []);
  const optimistic = outgoing ?? state.optimistic;
  const items = state.projection?.visibleTurnItems ?? NO_ITEMS;
  const resultOnly = useResultOnlyMessages(items);
  const personas = usePersonas();
  const routineRuns = useStoreSelector((shell) =>
    surface === "chat" ? shell.meta?.routineRuns : undefined,
  );
  const messageById = useStoreSelector((shell) =>
    surface === "chat" && shell.meta?.routineRuns?.length ? shell.messageById : undefined,
  );
  const rows = useMemo(() => {
    const direct = directTimelineRows(
      items,
      resultOnly,
      optimistic,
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
            messageById?.get(`tot-chat-message:${session.environmentId}:${id}`)?.work_id ??
            undefined,
        )
      : direct;
  }, [
    items,
    resultOnly,
    optimistic,
    state.projection?.messages,
    surface,
    personas,
    routineRuns,
    messageById,
    session.environmentId,
  ]);
  const initializing = hydratingShell || (!positioned && rows.length > 0);
  const { animate } = usePreferences();
  const smoothFollow = deriveDirectTimelineSmoothFollow(initializing, animate, state);
  const { listRef, following, showJump, onScroll, scrollToEnd, pauseFollow, initialScrollOffset } =
    useTimelineFollow(
      `tot:${session.thread.threadId}`,
      Boolean(state.projection || optimistic.length),
      smoothFollow,
      openAtLatest,
    );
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
  const showStart = deriveDirectTimelineShowStart(emptyState, state, rows);
  // Older desktops still use this signal. The current desktop opens at page load.
  const conversationReady =
    surface === "chat" &&
    state.status === "live" &&
    !!state.projection &&
    !hydratingShell &&
    (positioned || showStart || rows.length === 0);
  const hostUpdate = useStoreSelector((shell) => (surface === "chat" ? shell.hostUpdate : null));
  const recoveringUpdate = hostUpdate?.request?.phase === "completed" ? hostUpdate : null;
  useEffect(() => {
    const report = desktopBridge()?.reportConversationReady;
    if (!conversationReady || !report) return;
    let cancelled = false;
    let attempts = 0;
    let retry: ReturnType<typeof setTimeout>;
    const acknowledge = async () => {
      const ready = await report().catch(() => false);
      // Retry only this document's signal if Electron is still committing navigation.
      if (!cancelled && ready === false && ++attempts < 4)
        retry = setTimeout(() => void acknowledge(), 250);
    };
    void acknowledge();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [conversationReady]);
  useEffect(() => {
    if (!recoveringUpdate) return;
    let current = true;
    void session.thread.resume().then(() => {
      if (current && conversationReady && session.thread.getState().status === "live")
        store.finishHostUpdate(recoveringUpdate);
    });
    return () => {
      current = false;
    };
  }, [recoveringUpdate, conversationReady, session, store]);
  const stacks = useMemo(() => resultStacks(rows), [rows]);
  const projectionRuns = state.projection?.runs;
  // Tot's own conversation reads as turns; project threads in the work area keep their full log.
  const turns = useMemo(
    () => (surface === "chat" ? timelineTurns(rows, projectionRuns) : null),
    [rows, projectionRuns, surface],
  );
  const works = useMemo(() => {
    const map = new Map<string, TurnWork | null>();
    if (turns) {
      const workFor = indexTurnWork(items, projectionRuns ?? []);
      for (const [turn, runIds] of turns.runs) map.set(turn, workFor(runIds));
    }
    return map;
  }, [turns, items, projectionRuns]);
  const liveRunId =
    surface === "work-area" && state.status === "live"
      ? projectionRuns?.findLast((run) => ["running", "starting", "waiting"].includes(run.status))
          ?.id
      : undefined;
  const currentActivityKey = liveRunId
    ? rows.findLast(
        (row) => row.kind === "activity" && row.rows.some(({ item }) => item.runId === liveRunId),
      )?.key
    : undefined;
  const pending = Boolean(state.pending);
  const previousEntries = useRef<Map<string, TimelineEntry>>(new Map());
  const entries = useMemo(() => {
    const prev = previousEntries.current;
    const nextMap = new Map<string, TimelineEntry>();
    const result: TimelineEntry[] = [];
    const fullActivity = surface === "work-area";
    const inChat = surface === "chat";
    for (const row of rows) {
      const mark = turns?.marks.get(row.key);
      const showResults = row.kind === "message" && lastAssistant.get(row.row.item.runId) === row.key;
      const candidate: TimelineEntry = {
        key: row.key,
        row,
        fullActivity,
        currentActivity: row.key === currentActivityKey,
        showResults,
        showResultCards: inChat && showResults,
        pending,
        stack: stacks.get(row.key),
        mark,
        work: mark?.head ? works.get(row.key) : undefined,
      };
      const prior = prev.get(row.key);
      const kept = prior && sameTimelineEntry(prior, candidate) ? prior : candidate;
      nextMap.set(row.key, kept);
      result.push(kept);
    }
    previousEntries.current = nextMap;
    return result;
  }, [currentActivityKey, lastAssistant, pending, rows, stacks, surface, turns, works]);
  const olderRef = useRef(older);
  olderRef.current = older;
  const onLoadOlder = useCallback(() => void olderRef.current(), []);
  const hasMoreHistory = state.history.hasMore;
  const listHeader = useMemo(
    () => (
      <DirectTimelineDetails
        sectionState={{ surface, hasMore: hasMoreHistory, loading, onLoadOlder }}
      />
    ),
    [surface, hasMoreHistory, loading, onLoadOlder],
  );
  const contentContainerStyle = useMemo(
    () => ({ paddingBottom: composerInset + 16 }),
    [composerInset],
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
      {state.error && !hostUpdate && (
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
      ) : state.projection || optimistic.length ? (
        <LegendList<TimelineEntry>
          ref={listRef}
          data={entries}
          keyExtractor={entryKey}
          getItemType={entryType}
          estimatedItemSize={100}
          onLoad={onListLoad}
          initialScrollOffset={initialScrollOffset}
          initialScrollAtEnd={initialScrollOffset === undefined}
          maintainScrollAtEnd={timelineFollowOptions(
            following,
            optimistic.length,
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
          ListHeaderComponent={listHeader}
          renderItem={renderTimelineEntry}
          // The conversation runs behind the floating composer and stays visible around it; the
          // end padding lets the newest message scroll clear above the composer.
          contentContainerStyle={contentContainerStyle}
        />
      ) : state.error ? null : (
        <HistoryLoading
          label={surface === "work-area" ? "Loading thread history…" : "Loading conversation…"}
        />
      )}
      {(state.projection || optimistic.length > 0) && initializing && !showStart && !state.error && (
        // The list stays mounted (invisible) to measure; never leave the window looking empty.
        <HistoryLoading
          label={surface === "work-area" ? "Loading thread history…" : "Loading conversation…"}
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
          style={{ paddingBottom: composerInset }}
        />
      )}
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
    hasMore: boolean;
    loading: boolean;
    onLoadOlder: () => void;
  };
}) {
  const { surface, hasMore, loading, onLoadOlder } = sectionState;
  return (
    <div
      className={cn(
        "pb-3 text-center",
        surface === "chat" ? "pt-[var(--tot-chat-top,calc(8rem+var(--tot-safe-top)))]" : "pt-3",
      )}
    >
      {hasMore && (
        <Button variant="ghost" size="sm" disabled={loading} onClick={onLoadOlder}>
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
    onReply: () => void;
  };
}) {
  const { streaming, visibleText, item, pending, onReply } = sectionState;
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
          onClick={onReply}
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
  // The same generated image previews inline; its attachment remains as a file.
  const inline =
    text && item.type === "assistant_message"
      ? inlineGeneratedImageAttachments(report?.body ?? visibleText, attachments)
      : NO_INLINE;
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
        {attachments.map((attachment) =>
          inline.has(attachment.id) ? (
            <FileCard key={attachment.id} attachment={attachment} />
          ) : (
            <ChatAttachment key={attachment.id} attachment={attachment} variant="preview" />
          ),
        )}
      </div>
    </>
  );
}

function TimelineRowContent({ sectionState }: { sectionState: Parameters<typeof TimelineRow>[0] }) {
  const { row, showResults, showResultCards, pending, stack, fullActivity, currentActivity, mark, work } = sectionState;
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
          submittedAt={row.message.submittedAt}
          context={row.message.command.context}
        />
      );
      break;
    case "message":
      content =
        row.row.item.type === "user_message" ? (
          <UserMessageRow
            messageId={row.row.item.messageId}
            text={messageContent(row.row.item, row.source).text}
            attachments={messageContent(row.row.item, row.source).attachments}
            item={row.row.item}
            source={row.source}
            context={row.source?.context}
          />
        ) : (
          <MessageItem
            item={row.row.item}
            source={row.source}
            showResults={showResults}
            showResultCards={showResultCards}
            pending={pending}
            setup={row.setup}
            setupPersona={row.setupPersona}
            stack={stack}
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
        <Activity rows={row.rows} current={currentActivity} />
      ) : (
        <ConversationNotices rows={row.rows} />
      );
      break;
  }
  return (
    <div className="tot-thread-content-lane">
      {mark ? (
        <TotTurn mark={mark} work={work}>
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
    report: ReturnType<typeof parseTaskReport>;
    foldedReport: boolean;
    setup: Parameters<typeof MessageItem>[0]["setup"];
    setupPersona: Parameters<typeof MessageItem>[0]["setupPersona"];
    body: import("react").JSX.Element;
    replyToItem: () => void;
    showResults: Parameters<typeof MessageItem>[0]["showResults"];
    showResultCards: boolean;
    streaming: boolean;
    visibleText: ReturnType<typeof messageContent>["visibleText"];
    pending: boolean;
    inTurn: boolean;
  };
}) {
  const {
    inTurn,
    personaId,
    item,
    report,
    foldedReport,
    setup,
    setupPersona,
    body,
    replyToItem,
    showResults,
    showResultCards,
    streaming,
    visibleText,
    pending,
  } = sectionState;
  return (
    <div
      className={cn("group/message pt-3", personaId && !inTurn && "border-l border-border pl-4")}
      data-chat-message={item.id}
    >
      {personaId && !inTurn && <div className="mb-2"><PersonaSpeaker id={personaId} /></div>}
      {
        <MessageItemPersonaSetupReply
          sectionState={{ foldedReport, setup, personaId, setupPersona, body }}
        />
      }
      {report && (
        <EarlierReport report={report} runId={item.runId} onReply={replyToItem}>
          {body}
        </EarlierReport>
      )}
      {showResultCards && !streaming && <MessageResults item={item} />}
      {/* Copy and Reply sit once under a reply; an earlier message in the same run (its
          acknowledgement) would otherwise reserve an empty row between the two. */}
      {visibleText && (item.type !== "assistant_message" || showResults) && (
        <MessageItemDetails sectionState={{ streaming, visibleText, item, pending, onReply: replyToItem }} />
      )}
    </div>
  );
}
