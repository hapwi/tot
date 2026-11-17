import { versionedTitle } from "../../../src/task-target.ts";
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { SurfaceHeader } from "@/components/workbench/surface-header";
import { useSurfaceActive } from "@/components/workbench/surface-active";
import { share } from "@/state/share";
import { probe } from "@/lib/profile-probe";
import { LegendList } from "@legendapp/list/react";
import {
  AlertCircleIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  ChevronRightIcon,
  TerminalIcon,
  FilePenLineIcon,
  BrainIcon,
  WrenchIcon,
} from "@/components/icons";
import { getJson, type Agent, type AgentThreadResponse, type ThreadItem } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  MAINTAIN_SCROLL_AT_END,
  MAINTAIN_VISIBLE_CONTENT_POSITION,
  useTimelineFollow,
} from "@/hooks/use-timeline-follow";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Message, MessageContent } from "@/components/ui/message";
import { Spinner } from "@/components/ui/spinner";
import { Markdown } from "@/components/markdown";
import { activityLabel, activityRunning, isTaskUpdate } from "@/lib/thread-presentation";
import {
  agentTurns,
  threadItemKey as itemKey,
  threadUser as isUser,
  threadAssistant as isAssistant,
  type TurnRow,
} from "@/lib/agent-turns";
import { WorkLogRow, WorkLogDetails } from "@/components/work-log";
import { ArtifactFrame } from "@/components/chat-media";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { AgentElapsed } from "@/components/agent-task";
import { ProviderIcon } from "@/components/provider-icon";
import { useThreadModel } from "@/hooks/use-thread-model";
import { cachedThread, cacheThread, threadCacheKey } from "@/lib/agent-thread-cache";
import { useStoreSelector } from "@/state/selectors";
import { useNativeThreadEnvironment } from "@/hooks/use-native-thread";
import { NativeAgentThread } from "@/components/native-agent-thread";
import { AgentMessageRow } from "@/components/chat/agent-message";
import { useDirectChat } from "@/components/chat/chat-context";

const threadDisclosures = new Map<string, Set<string>>();
const POLL_MS = 5000;
const READ_TIMEOUT_MS = 30_000;
const ThreadEnvironment = createContext<string | undefined>(undefined);
function threadUrl(
  threadId: string,
  params: Record<string, string | number> = {},
  environmentId?: string | null,
) {
  return `/api/agent?${new URLSearchParams({ threadId, ...(environmentId ? { environmentId } : {}), ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) })}`;
}

function threadChrome(snapshot: AgentThreadResponse | null, agent: Agent) {
  const thread = snapshot?.thread;
  const activeId = typeof thread?.activeRunId === "string" ? thread.activeRunId : null;
  const currentRun = snapshot?.recentRuns?.find(
    (run) => run.runId === (activeId ?? thread?.latestRunId ?? agent.runId),
  );
  const status =
    currentRun?.status ?? (typeof thread?.status === "string" ? thread.status : agent.status);
  const title = versionedTitle(
    typeof thread?.title === "string" ? thread.title : agent.title,
    agent.targetVersion,
  );
  return {
    thread,
    activeId,
    currentRun,
    status,
    title,
    artifacts: snapshot?.artifacts ?? [],
    startedAt: currentRun?.startedAt ?? agent.startedAt,
    completedAt: currentRun?.completedAt,
  };
}

function AgentThreadHeader({
  agent,
  title,
  onBack,
  embedded,
}: {
  agent: Agent;
  title: string;
  onBack: () => void;
  embedded?: boolean;
}) {
  if (embedded) return <SurfaceHeader title={title} />;
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-2 text-sm",
        embedded ? "border-b border-border/70 px-4 py-2.5" : "px-5 pt-16 pb-4 sm:px-6",
      )}
    >
      {!embedded && (
        <Button variant="ghost" size="icon-sm" onClick={onBack} aria-label="Back to Tot">
          <ArrowLeftIcon />
        </Button>
      )}
      <span className="shrink-0 text-muted-foreground">{agent.projectTitle || "Workspace"}</span>
      <span aria-hidden className="text-muted-foreground/50">
        /
      </span>
      <h2 className="min-w-0 truncate font-medium" title={title}>
        {title}
      </h2>
    </div>
  );
}

function AgentThreadContext({
  agent,
  thread,
  run,
}: {
  agent: Agent;
  thread?: AgentThreadResponse["thread"];
  run?: NonNullable<AgentThreadResponse["recentRuns"]>[number];
}) {
  const live = useStoreSelector(
    (state) =>
      state.agents?.agents.find(
        (item) => item.threadId === agent.threadId && item.environmentId === agent.environmentId,
      ) ??
      state.agents?.paused.find(
        (item) => item.threadId === agent.threadId && item.environmentId === agent.environmentId,
      ),
  );
  const known = live ?? agent;
  const providerInstanceId =
    run?.providerInstanceId ??
    (typeof thread?.providerInstanceId === "string"
      ? thread.providerInstanceId
      : known.providerInstanceId);
  const model = useThreadModel(
    {
      providerInstanceId,
      driverKind: providerInstanceId === known.providerInstanceId ? known.driverKind : null,
      model: run?.model ?? (typeof thread?.model === "string" ? thread.model : known.model),
    },
    agent.environmentId,
  );
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {model.driverKind && <ProviderIcon driverKind={model.driverKind} className="size-3.5 shrink-0" />}
      <span className="wrap-anywhere">
        {[model.label, known.projectTitle].filter(Boolean).join(" · ")}
      </span>
    </div>
  );
}

function AgentThreadError({ error, onRetry }: { error: string | null; onRetry: () => void }) {
  if (!error) return null;
  return (
    <Alert
      data-work-area-error
      variant="destructive"
      className="mx-auto mb-2 w-[calc(100%-2.5rem)] max-w-3xl"
    >
      <AlertDescription>
        {error}{" "}
        <Button variant="ghost" size="xs" onClick={onRetry}>
          Retry
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function AgentThreadHistory({
  subagent,
  historyBefore,
  readingOlder,
  empty,
  onLoad,
}: {
  subagent: boolean;
  historyBefore: number | null;
  readingOlder: boolean;
  empty: boolean;
  onLoad: () => void;
}) {
  const earlier = historyBefore !== null && historyBefore > 0;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col items-center gap-3 px-5 pt-2 pb-6">
      {subagent && <span className="text-xs text-muted-foreground">Subagent · read-only</span>}
      {earlier && (
        <Button variant="ghost" size="sm" disabled={readingOlder} onClick={onLoad}>
          {readingOlder && <Spinner data-icon="inline-start" />}Load earlier activity
        </Button>
      )}
      {empty && <p className="text-sm text-muted-foreground">No messages in this thread yet.</p>}
    </div>
  );
}

function AgentThreadJump({ showJump, onJump }: { showJump: boolean; onJump: () => void }) {
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={onJump}
      tabIndex={showJump ? 0 : -1}
      aria-hidden={!showJump}
      className={cn(
        "absolute bottom-3 left-1/2 -translate-x-1/2 rounded-lg border shadow-sm",
        !showJump && "pointer-events-none opacity-0",
      )}
    >
      <ArrowDownIcon data-icon="inline-start" />
      Jump to latest
    </Button>
  );
}

/** T3 turn folds + supported recent-window reads. This view never sends to a worker. */
export function AgentThreadView(props: {
  agent: Agent;
  onBack: () => void;
  environmentKey: string;
  embedded?: boolean;
}) {
  const native = useNativeThreadEnvironment(props.agent);
  const main = useDirectChat();
  return native && main ? (
    <NativeAgentThread
      agent={props.agent}
      environmentId={native}
      onBack={props.onBack}
      embedded={props.embedded}
    />
  ) : (
    <LegacyAgentThreadView {...props} />
  );
}

function LegacyAgentThreadView({
  agent,
  onBack,
  environmentKey,
  embedded = false,
}: {
  agent: Agent;
  onBack: () => void;
  environmentKey: string;
  embedded?: boolean;
}) {
  return (
    <LegacyAgentThreadViewContent
      {...useLegacyAgentThreadViewController({ agent, onBack, environmentKey, embedded })}
    />
  );
}

function useLegacyAgentThreadViewController({
  agent,
  onBack,
  environmentKey,
  embedded = false,
}: {
  agent: Agent;
  onBack: () => void;
  environmentKey: string;
  embedded?: boolean;
}) {
  probe("AgentThreadView", agent.threadId);
  const surfaceActive = useSurfaceActive();
  const cacheKey = threadCacheKey(
    `${environmentKey}:${agent.environmentId ?? "primary"}`,
    agent.threadId,
  );
  const cached = useMemo(() => cachedThread(cacheKey), [cacheKey]);
  const [expanded, setExpanded] = useState(
    () => threadDisclosures.get(cacheKey) ?? new Set<string>(),
  );
  const [items, setItems] = useState<ThreadItem[]>(cached?.items ?? []);
  const itemsRef = useRef(items);
  const [snapshot, setSnapshot] = useState<AgentThreadResponse | null>(cached ?? null);
  const [loaded, setLoaded] = useState(Boolean(cached));
  const [readingOlder, setReadingOlder] = useState(false);
  const [historyBefore, setHistoryBefore] = useState<number | null>(
    cached?.historyBefore ?? cached?.items[0]?.position ?? null,
  );
  const historyRef = useRef(historyBefore);
  const [error, setError] = useState<string | null>(null);
  const cursor = useRef<number | null>(cached?.afterPosition ?? null);
  const busy = useRef(false);
  const disposed = useRef(false);
  const { listRef, following, showJump, onScroll, scrollToEnd, pauseFollow, initialScrollOffset } =
    useTimelineFollow(`agent:${cacheKey}`, loaded);
  function toggle(key: string) {
    pauseFollow();
    const next = new Set(expanded);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    threadDisclosures.set(cacheKey, next);
    if (threadDisclosures.size > 50) {
      const oldest = threadDisclosures.keys().next().value;
      if (oldest !== undefined) threadDisclosures.delete(oldest);
    }
    setExpanded(next);
  }
  const read = useCallback(
    async (older = false) => {
      if (busy.current || disposed.current) return;
      busy.current = true;
      if (older) setReadingOlder(true);
      try {
        const params: Record<string, string | number> = older
          ? { beforePosition: historyRef.current! }
          : cursor.current === null
            ? { window: "recent" }
            : { afterPosition: cursor.current };
        const res = await getJson<AgentThreadResponse>(
          threadUrl(agent.threadId, params, agent.environmentId),
          {
            signal: AbortSignal.timeout(READ_TIMEOUT_MS),
          },
        );
        if (disposed.current) return;
        const byKey = new Map(itemsRef.current.map((item) => [itemKey(item), item]));
        for (const item of res.items) {
          const previous = byKey.get(itemKey(item));
          const keepExpanded =
            previous?.text &&
            typeof item.nextTextOffset === "number" &&
            previous.text.length > (item.text?.length ?? 0) &&
            previous.text.startsWith(item.text ?? "");
          byKey.set(
            itemKey(item),
            share(
              previous,
              keepExpanded
                ? {
                    ...previous,
                    ...item,
                    text: previous.text,
                    nextTextOffset: previous.nextTextOffset,
                  }
                : { ...previous, ...item },
            ),
          );
        }
        itemsRef.current = share(
          itemsRef.current,
          [...byKey.values()].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)),
        );
        setItems(itemsRef.current);
        if (older || cursor.current === null) {
          historyRef.current = res.historyBefore ?? null;
          setHistoryBefore(historyRef.current);
        }
        if (!older && res.items.length)
          cursor.current = Math.max(0, (res.items.at(-1)?.position ?? 1) - 1);
        setSnapshot((previous) => share(previous, res));
        cacheThread(cacheKey, {
          ...res,
          items: itemsRef.current,
          afterPosition: cursor.current,
          historyBefore: historyRef.current,
        });
        setLoaded(true);
        setError(null);
      } catch (e) {
        if (!disposed.current) {
          setError(
            e instanceof DOMException && e.name === "TimeoutError"
              ? "Reading this thread timed out. Retry to load its recent activity."
              : e instanceof Error
                ? e.message
                : "The thread could not be read.",
          );
          setLoaded(true);
        }
      } finally {
        busy.current = false;
        if (!disposed.current) setReadingOlder(false);
      }
    },
    [agent.threadId, agent.environmentId, cacheKey],
  );
  useEffect(() => {
    disposed.current = false;
    if (!surfaceActive)
      return () => {
        disposed.current = true;
      };
    // The first read never waits for visibility, so an opened thread loads even in a background
    // tab; only the repeating refresh pauses while hidden.
    const poll = () => {
      if (disposed.current || document.hidden) return;
      void read();
    };
    const timer = setInterval(poll, POLL_MS);
    void read();
    document.addEventListener("visibilitychange", poll);
    return () => {
      disposed.current = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [read, surfaceActive]);
  // Bound mounted history only after the reader returns to the end; older content remains pageable.
  useEffect(() => {
    if (!following || items.length < 2) return;
    let bytes = items.reduce((sum, item) => sum + (item.text?.length ?? 0) * 2 + 512, 0),
      from = 0;
    while (from < items.length - 1 && (items.length - from > 600 || bytes > 3_000_000)) {
      bytes -= (items[from].text?.length ?? 0) * 2 + 512;
      from++;
    }
    if (!from) return;
    const kept = items.slice(from);
    itemsRef.current = kept;
    historyRef.current = kept[0]?.position ?? null;
    setHistoryBefore(historyRef.current);
    setItems(kept);
  }, [items, following]);
  const { thread, activeId, currentRun, status, title, artifacts, startedAt, completedAt } =
    threadChrome(snapshot, agent);
  const rows = useMemo(
    () => agentTurns(items, snapshot?.artifacts ?? [], snapshot?.recentRuns, activeId),
    [items, snapshot, activeId],
  );
  function expand(next: ThreadItem) {
    itemsRef.current = itemsRef.current.map((item) =>
      itemKey(item) === itemKey(next) ? next : item,
    );
    setItems(itemsRef.current);
    const previous = cachedThread(cacheKey);
    if (previous) cacheThread(cacheKey, { ...previous, items: itemsRef.current });
  }
  const renderItem = ({ item: row }: { item: TurnRow }) => (
    <div className="mx-auto w-full max-w-3xl px-5 pb-6 sm:px-6">
      {row.kind === "turn" ? (
        <Collapsible open={expanded.has(row.key)} onOpenChange={() => toggle(row.key)}>
          <CollapsibleTrigger
            className="flex min-h-9 max-w-full items-center gap-2 rounded-md px-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`${row.label}${row.failed ? ", includes failed activity" : ""}`}
          >
            {row.active && <Spinner className="size-3.5" />}
            <span>{row.label}</span>
            {row.failed && (
              <AlertCircleIcon
                aria-label="Includes failed activity"
                className="size-3.5 text-destructive"
              />
            )}
            <ChevronRightIcon
              className={cn(
                "size-3.5 transition-transform motion-reduce:transition-none",
                expanded.has(row.key) && "rotate-90",
              )}
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="mt-2 flex flex-col gap-4 border-l border-border/60 pl-4">
              {row.items.map((item) => {
                const artifact = artifacts.find((a) => a.itemId === item.itemId);
                return artifact ? (
                  <ArtifactFrame key={artifact.id} artifact={artifact} />
                ) : (
                  <ThreadItemRow
                    key={itemKey(item)}
                    item={item}
                    threadId={agent.threadId}
                    onExpanded={expand}
                    open={expanded.has(itemKey(item))}
                    onToggle={() => toggle(itemKey(item))}
                  />
                );
              })}
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : row.kind === "visual" ? (
        <ArtifactFrame artifact={row.artifact} />
      ) : (
        <ThreadItemRow
          item={row.item}
          threadId={agent.threadId}
          onExpanded={expand}
          open={expanded.has(row.key)}
          onToggle={() => toggle(row.key)}
        />
      )}
    </div>
  );
  const historyEmpty = items.length === 0 && !error;

  return {
    agent,
    artifacts,
    completedAt,
    currentRun,
    embedded,
    error,
    expanded,
    following,
    historyBefore,
    historyEmpty,
    initialScrollOffset,
    listRef,
    loaded,
    onBack,
    onScroll,
    pauseFollow,
    read,
    readingOlder,
    renderItem,
    rows,
    scrollToEnd,
    showJump,
    startedAt,
    status,
    thread,
    title,
  };
}

function LegacyAgentThreadViewContent({
  agent,
  artifacts,
  completedAt,
  currentRun,
  embedded,
  error,
  expanded,
  following,
  historyBefore,
  historyEmpty,
  initialScrollOffset,
  listRef,
  loaded,
  onBack,
  onScroll,
  pauseFollow,
  read,
  readingOlder,
  renderItem,
  rows,
  scrollToEnd,
  showJump,
  startedAt,
  status,
  thread,
  title,
}: ReturnType<typeof useLegacyAgentThreadViewController>) {
  return (
    <ThreadEnvironment.Provider value={agent.environmentId ?? undefined}>
      <section
        data-work-area-ready={Boolean(loaded && !error)}
        aria-label={`Viewing agent: ${title}`}
        className="relative flex min-h-0 flex-1 flex-col"
      >
        <AgentThreadHeader agent={agent} title={title} onBack={onBack} embedded={embedded} />
        <AgentThreadError error={error} onRetry={() => void read()} />
        <div className="relative min-h-0 flex-1">
          {loaded ? (
            <LegendList<TurnRow>
              ref={listRef}
              data={rows}
              extraData={expanded}
              keyExtractor={(row) => row.key}
              renderItem={renderItem}
              estimatedItemSize={100}
              initialScrollOffset={initialScrollOffset}
              initialScrollAtEnd={initialScrollOffset === undefined}
              maintainScrollAtEnd={following ? MAINTAIN_SCROLL_AT_END : false}
              maintainScrollAtEndThreshold={1}
              maintainVisibleContentPosition={MAINTAIN_VISIBLE_CONTENT_POSITION}
              onScroll={onScroll}
              className="h-full min-h-0 overflow-x-hidden overscroll-y-contain [overflow-anchor:none]"
              ListHeaderComponent={
                <AgentThreadHistory
                  subagent={thread?.relationshipToParent === "subagent"}
                  historyBefore={historyBefore}
                  readingOlder={readingOlder}
                  empty={historyEmpty}
                  onLoad={() => {
                    pauseFollow();
                    void read(true);
                  }}
                />
              }
              ListFooterComponent={
                <div className="mx-auto flex max-w-3xl flex-col gap-3 px-5 pb-6">
                  {artifacts
                    .filter((artifact) => !artifact.itemId)
                    .map((artifact) => (
                      <ArtifactFrame key={artifact.id} artifact={artifact} />
                    ))}
                </div>
              }
            />
          ) : (
            <div
              role="status"
              className="mx-auto flex max-w-3xl items-center gap-2 px-5 py-4 text-sm text-muted-foreground"
            >
              <Spinner /> Reading recent activity…
            </div>
          )}
          <AgentThreadJump showJump={showJump} onJump={() => scrollToEnd(true)} />
        </div>
        <div className="mx-auto flex min-h-10 w-full max-w-3xl shrink-0 items-center gap-2 border-t border-border/50 px-5 pt-2 pb-[max(0.5rem,var(--tot-safe-bottom))] text-xs text-muted-foreground sm:px-6">
          <AgentThreadContext agent={agent} thread={thread} run={currentRun} />
          <span className="ml-auto shrink-0 capitalize">{status}</span>
          <AgentElapsed status={status} startedAt={startedAt} completedAt={completedAt} />
          <span className="shrink-0">Read-only</span>
        </div>
      </section>
    </ThreadEnvironment.Provider>
  );
}

type ThreadItemProps = {
  item: ThreadItem;
  threadId: string;
  onExpanded: (item: ThreadItem) => void;
  open: boolean;
  onToggle: () => void;
};

function UserThreadItem({ item, threadId, onExpanded }: ThreadItemProps) {
  const environmentId = useContext(ThreadEnvironment);
  const text = item.text?.trim() ?? "";
  const task = isTaskUpdate(item);
  if (task)
    return (
      <AgentMessageRow
        text={text}
        senderThreadId={item.senderThreadId}
        environmentId={environmentId}
      >
        <MoreText item={item} threadId={threadId} onExpanded={onExpanded} />
      </AgentMessageRow>
    );
  return (
    <Message align="end">
      <MessageContent>
        <Bubble variant="muted" align="end" className="max-w-[90%] sm:max-w-[85%]">
          <BubbleContent className="flex flex-col gap-3 rounded-2xl bg-(--message-surface) px-4 py-3">
            <Markdown text={text} />
            <MoreText item={item} threadId={threadId} onExpanded={onExpanded} />
          </BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  );
}

function AssistantThreadItem({ item, threadId, onExpanded }: ThreadItemProps) {
  return (
    <Message>
      <MessageContent>
        <Markdown
          text={item.text?.trim() ?? ""}
          resultCards
          messageId={`${threadId}:${item.itemId}`}
          streaming={activityRunning(item)}
        />
        <MoreText item={item} threadId={threadId} onExpanded={onExpanded} />
      </MessageContent>
    </Message>
  );
}

function activityPresentation(item: ThreadItem) {
  const status = (item.status ?? "").toLowerCase();
  const failed = /error|fail/.test(status);
  const running = /running|in_progress|started|streaming|pending/.test(status);
  const Icon =
    item.type === "command_execution"
      ? TerminalIcon
      : item.type === "file_change"
        ? FilePenLineIcon
        : item.type === "reasoning"
          ? BrainIcon
          : WrenchIcon;
  return { failed, running, Icon, label: activityLabel(item) };
}

function activityIcon(running: boolean, failed: boolean, Icon: typeof TerminalIcon) {
  if (running) return <Spinner />;
  if (failed) return <AlertCircleIcon className="size-3.5 text-destructive" />;
  return <Icon className="size-3.5" />;
}

function activityTrailing(running: boolean, failed: boolean) {
  if (failed) return <span className="text-xs text-destructive">Failed</span>;
  if (running) return <span className="text-xs text-muted-foreground">Running</span>;
  return null;
}

function ActivityThreadItem({ item, threadId, onExpanded, open, onToggle }: ThreadItemProps) {
  const text = item.text?.trim() ?? "";
  const { failed, running, Icon, label } = activityPresentation(item);
  return (
    <WorkLogRow
      icon={activityIcon(running, failed, Icon)}
      label={
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex w-full min-w-0 items-center gap-2 text-left"
          title={label}
        >
          <span className={cn("truncate", failed && "text-destructive")}>{label}</span>
          {text && (
            <ChevronRightIcon
              className={cn(
                "size-3 shrink-0 text-muted-foreground/60 transition-transform",
                open && "rotate-90",
              )}
            />
          )}
        </button>
      }
      trailing={activityTrailing(running, failed)}
    >
      {open && (
        <WorkLogDetails followLive={running}>
          <pre className="font-mono text-xs whitespace-pre-wrap break-words">{text}</pre>
          <MoreText item={item} threadId={threadId} onExpanded={onExpanded} />
        </WorkLogDetails>
      )}
    </WorkLogRow>
  );
}

function ThreadItemRow(props: ThreadItemProps) {
  probe("ThreadItemRow", `${props.threadId}:${props.item.itemId ?? props.item.position}`);
  if (isUser(props.item)) return <UserThreadItem {...props} />;
  if (isAssistant(props.item)) return <AssistantThreadItem {...props} />;
  return <ActivityThreadItem {...props} />;
}

// Loads the rest of an item cut at the backend's 10,000-character limit.
function MoreText({
  item,
  threadId,
  onExpanded,
}: {
  item: ThreadItem;
  threadId: string;
  onExpanded: (item: ThreadItem) => void;
}) {
  const environmentId = useContext(ThreadEnvironment);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!item.itemId || typeof item.nextTextOffset !== "number") return null;

  async function load() {
    setLoading(true);
    try {
      const res = await getJson<AgentThreadResponse>(
        threadUrl(
          threadId,
          { itemId: item.itemId!, textOffset: item.nextTextOffset! },
          environmentId,
        ),
      );
      const piece = res.items.find((piece) => piece.itemId === item.itemId);
      if (!piece) throw new Error("T3 did not return the requested text continuation.");
      const chunk = piece.text ?? "";
      const next = piece.nextTextOffset ?? null;
      onExpanded({ ...item, text: `${item.text ?? ""}${chunk}`, nextTextOffset: next });
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The rest could not be read.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mt-1 flex items-center gap-2 text-xs">
      <Button variant="ghost" size="xs" disabled={loading} onClick={load}>
        {loading && <Spinner data-icon="inline-start" />}
        Show more
      </Button>
      {error && <span className="text-destructive">{error}</span>}
    </div>
  );
}
