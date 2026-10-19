import { GoalCard } from '@/components/goal-card'
import { ResourceLink } from '@/hooks/use-resource-url'
import { probe } from '@/lib/profile-probe'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type RefObject } from 'react'
import { LegendList } from '@legendapp/list/react'
import { AlertCircleIcon, CheckIcon, ChevronRightIcon, ArrowDownIcon, BrainIcon, CornerLeftUpIcon, FlagIcon, PaperclipIcon, ReplyIcon, TerminalIcon, WrenchIcon } from 'lucide-react'

import { relativeTime, terminalStatuses, type Activity, type ChatMessage, type PullRequest, type ReleaseEvent, type Work } from '@/lib/api'
import { useMessage, useMessages, useRequestMessage, useStoreSelector, useWork } from '@/state/selectors'
import { RETAINED_MESSAGES, useTotStore, type TotClientState } from '@/state/tot-store'
import { Spinner } from '@/components/ui/spinner'
import { arrayElementsEqual, shallowEqual } from '@/state/share'
import { useStableCallback } from '@/hooks/use-stable-callback'
import { cn } from '@/lib/utils'
import { MAINTAIN_SCROLL_AT_END, MAINTAIN_VISIBLE_CONTENT_POSITION, useTimelineFollow } from '@/hooks/use-timeline-follow'
import { Button } from '@/components/ui/button'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Marker, MarkerContent } from '@/components/ui/marker'
import { Message, MessageContent, MessageFooter } from '@/components/ui/message'
import { Markdown } from '@/components/markdown'
import { ArtifactFrame, ChatImage } from '@/components/chat-media'
import { usePreferences } from '@/components/preferences'
import { PullRequestCard } from '@/components/pull-request-card'
import { isShippedRelease, ReleaseCard } from '@/components/release-card'
import { excerpt } from '@/lib/excerpt'
import { activityFailed, activityRunning, messageHasContent, responseSegments, responseTimeline } from '@/lib/thread-presentation'
import { chatActivityLabel, chatActivityPhase, type ChatActivityPhase } from '@/lib/chat-activity'
import { WorkLogList, WorkLogRow } from '@/components/work-log'
import { Attachment, AttachmentMedia, AttachmentTrigger } from '@/components/ui/attachment'

function dayLabel(value: string) {
  const date = new Date(value)
  const today = new Date()
  const yesterday = new Date(Date.now() - 86400000)
  if (date.toDateString() === today.toDateString()) return 'Today'
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
}

type Row =
  | { kind: 'day'; key: string; label: string }
  /** `messageId` is the group's first message; `updateIds` lists every message of a grouped response. Content is read by id. */
  | { kind: 'message'; key: string; messageId: string; updateIds?: readonly string[]; showRequest: boolean; user: boolean; bucket: number }
  | { kind: 'pr'; key: string; pr: PullRequest }
  | { kind: 'release'; key: string; release: ReleaseEvent }
  | { kind: 'goal'; key: string; workId: string }
  | { kind: 'activity'; key: string }
  | { kind: 'work-log'; key: string; workId: string }

type Entry = { key: string; order: number; messages: ChatMessage[]; release?: ReleaseEvent; goalWorkId?: string; goalAt?: number; activityWorkId?: string; activityAt?: number }
const time = (value?: string | null) => { const parsed = Date.parse(value ?? ''); return Number.isFinite(parsed) ? parsed : undefined }

// One response group per durable request (work_id), across worker returns and coordinator runs.
// Its children keep storage order; the group sits at its final response event once T3 work actually
// finished, otherwise at its first reply. Polls and streaming never move it. Keys are stable so
// LegendList keeps measured sizes, and day markers follow the presented order.
// A verified release receipt is its own row at its shipped time, keyed by its durable ID,
// so a reload or reconnect that repeats it never adds a second card.
function buildRows(messages: ChatMessage[], prs: PullRequest[], releases: ReleaseEvent[], goals: { workId: string; revisions: { workId: string }[] }[], works: Work[]): Row[] {
  const entries: Entry[] = []
  const groups = new Map<string, Entry>()
  messages.filter(messageHasContent).forEach((message, order) => {
    if (message.role !== 'assistant' || !message.work_id) { entries.push({ key: `message:${message.id}`, order, messages: [message] }); return }
    const key = `response:${message.work_id}`
    let group = groups.get(key)
    if (!group) { group = { key, order, messages: [] }; groups.set(key, group); entries.push(group) }
    group.messages.push(message)
  })
  for (const goal of goals) {
    const anchor = messages.find(message => message.role === 'user' && goal.revisions.some(r => r.workId === message.id))
    if (anchor) entries.push({ key: `goal:${goal.workId}`, order: messages.indexOf(anchor) + 0.5, messages: [], goalWorkId: goal.workId, goalAt: time(anchor.created_at) ?? 0 })
  }
  const visibleRequests = new Set(messages.map(message => message.work_id ?? message.id))
  for (const work of works) if (visibleRequests.has(work.id) && (work.threadActivity?.length || work.error) && !groups.has(`response:${work.id}`)) {
    entries.push({ key: `response:${work.id}`, order: messages.length + entries.length, messages: [], activityWorkId: work.id, activityAt: time(work.threadActivity?.[0]?.createdAt ?? work.updated_at) })
  }
  const shipped = new Map<string, ReleaseEvent>()
  for (const release of releases ?? []) if (isShippedRelease(release) && !shipped.has(release.id)) shipped.set(release.id, release)
  for (const release of shipped.values()) entries.push({ key: `release:${release.id}`, order: messages.length + entries.length, messages: [], release })
  const position = (entry: Entry) => Math.max(-Infinity, ...entry.messages.map(message => time(message.response_event_at) ?? -Infinity)) as number
  const messageAt = (entry: Entry) => { const final = position(entry); return Number.isFinite(final) ? final : time(entry.messages[0].created_at) ?? 0 }
  // A receipt sits at its shipped time, but never above the response that reported its work.
  const at = (entry: Entry) => {
    if (entry.activityWorkId) return entry.activityAt ?? 0
    if (entry.goalWorkId) return entry.goalAt ?? 0
    if (!entry.release) return messageAt(entry)
    const owner = groups.get(`response:${entry.release.workId}`)
    return Math.max(time(entry.release.shippedAt) ?? 0, owner ? messageAt(owner) : -Infinity)
  }
  entries.sort((a, b) => at(a) - at(b) || a.order - b.order)

  const rows: Row[] = []
  let previousDay: string | undefined
  let previous: Entry | undefined
  for (const entry of entries) {
    const day = new Date(at(entry)).toDateString()
    if (day !== previousDay) rows.push({ kind: 'day', key: `day:${day}`, label: dayLabel(new Date(at(entry)).toISOString()) })
    previousDay = day
    const before = previous
    previous = entry
    if (entry.goalWorkId) { rows.push({ kind: 'goal', key: entry.key, workId: entry.goalWorkId }); continue }
    if (entry.release) { rows.push({ kind: 'release', key: entry.key, release: entry.release }); continue }
    if (entry.activityWorkId) { rows.push({ kind: 'work-log', key: entry.key, workId: entry.activityWorkId }); continue }
    const [message] = entry.messages
    const grouped = message.role === 'assistant' && Boolean(message.work_id)
    // The request is referenced only when it is not the row directly above the response.
    const showRequest = Boolean(grouped && before?.messages[0]?.id !== message.work_id)
    // LegendList averages unmeasured sizes per type: doubling-length buckets keep one long or streaming reply from skewing the rest.
    const length = entry.messages.reduce((total, item) => total + item.text.length, 0)
    rows.push({ kind: 'message', key: entry.key, messageId: message.id, updateIds: grouped ? entry.messages.map(item => item.id) : undefined, showRequest, user: message.role === 'user', bucket: Math.max(0, Math.floor(Math.log2(length / 1000))) })
    if (message.role === 'assistant' && message.work_id) for (const pr of prs ?? []) if (pr.workId === message.work_id) rows.push({ kind: 'pr', key: `pr:${pr.id}`, pr })
  }
  return rows
}

function rowUnchanged(a: Row, b: Row) {
  if (a.kind !== b.kind || a.key !== b.key) return false
  switch (a.kind) {
    case 'day': return a.label === (b as typeof a).label
    case 'message': {
      const next = b as typeof a
      return a.messageId === next.messageId && a.showRequest === next.showRequest && a.bucket === next.bucket && a.user === next.user
        && (a.updateIds === next.updateIds || (Boolean(a.updateIds && next.updateIds) && arrayElementsEqual(a.updateIds!, next.updateIds!)))
    }
    case 'pr': return a.pr === (b as typeof a).pr
    case 'release': return a.release === (b as typeof a).release
    case 'goal': return a.workId === (b as typeof a).workId
    case 'activity': return true
    case 'work-log': return a.workId === (b as typeof a).workId
  }
}

/** Rows that did not change keep their identity, as T3 `computeStableMessagesTimelineRows`; a streaming update replaces only its own row. */
function computeStableRows(previous: Row[], next: Row[]) {
  const byKey = new Map(previous.map(row => [row.key, row]))
  const stable = next.map(row => { const old = byKey.get(row.key); return old && rowUnchanged(old, row) ? old : row })
  return arrayElementsEqual(previous, stable) ? previous : stable
}

/** Timeline rows from the store. The list keeps its identity while only message content changes. */
function useTimelineRows() {
  const select = useMemo(() => {
    let previous: Row[] = []
    return (state: TotClientState) => {
      // Durable rows a live reply is still streaming into read its live text.
      const durable = state.thread.replies.length ? state.messages.map(message => state.messageById.get(message.id) ?? message) : state.messages
      const built = buildRows(state.echoes.length || state.liveReplies.length ? [...durable, ...state.echoes, ...state.liveReplies] : durable, state.pullRequests, state.releases, state.work.flatMap(work => work.goal ? [work.goal] : []), state.work)
      previous = computeStableRows(previous, built)
      return previous
    }
  }, [])
  return useStoreSelector(select, arrayElementsEqual)
}

const ACTIVITY_ROWS: Row[] = [{ kind: 'activity', key: 'activity' }]
/** How far below the header an anchored new turn settles, as T3's CHAT_TIMELINE_ANCHOR_OFFSET. */
const ANCHOR_OFFSET = 24
const rowType = (row: Row) => row.kind === 'message' ? `message:${row.user ? 'user' : 'assistant'}:${row.bucket}` : row.kind
const rowKey = (row: Row) => row.key

type ConversationProps = {
  name: string
  /** True only while real T3 execution runs; the same value moves the header companion. */
  working?: boolean
  /** Receives the follow-to-end action so the composer can pin the view on the user's own send. */
  scrollToEndRef: RefObject<((animated?: boolean) => void) | null>
  /** Starts a direct reply to one exact assistant message. */
  onReply: (message: ChatMessage, kind?: 'message' | 'group') => void
  onRetryMessage?: (id: string) => void
  composerInset?: number
  /** Opens a response's assignment in the work area. */
  onOpenWork?: (workId: string) => void
}

type RowHandlers = Pick<ChatRowProps, 'onJumpToMessage' | 'onReply' | 'onRetryMessage' | 'onOpenWork'>
/** Everything a row needs beyond its own data. It changes only with the highlight, the working line or the name. */
type ListExtra = { handlers: RowHandlers; highlighted: string | null; activity: ChatActivityPhase | null; name: string; since: string | null }

const ownsMessage = (row: Extract<Row, { kind: 'message' }>, id: string | null) => id !== null && (row.messageId === id || Boolean(row.updateIds?.includes(id)))

function renderRow({ item, extraData }: { item: Row; extraData: ListExtra }) {
  const { handlers, highlighted, activity, name, since } = extraData
  const user = item.kind === 'message' && item.user
  return (
    // LegendList paints each row inside a `contain: paint` box. The top padding keeps a jump
    // highlight drawn outside a bubble's or update's edge inside that box instead of clipped flat.
    <div data-message-id={user ? item.messageId : undefined} tabIndex={user ? -1 : undefined} className={cn('mx-auto w-full max-w-3xl px-5 pt-2 outline-none sm:px-6', user ? 'pb-1' : 'pb-4')}>
      {item.kind === 'day' ? (
        <Marker variant="separator" className="text-xs">
          <MarkerContent>{item.label}</MarkerContent>
        </Marker>
      ) : item.kind === 'message' ? (
        <ChatRow messageId={item.messageId} updateIds={item.updateIds} showRequest={item.showRequest} highlighted={ownsMessage(item, highlighted) ? highlighted : null} name={name} {...handlers} />
      ) : item.kind === 'goal' ? (
        <GoalCard workId={item.workId} onOpen={handlers.onOpenWork} />
      ) : item.kind === 'release' ? (
        <ReleaseCard release={item.release} />
      ) : item.kind === 'activity' ? (
        <WorkingLine phase={activity!} since={since} />
      ) : item.kind === 'work-log' ? (
        <ChatWorkLog workId={item.workId} />
      ) : (
        <PullRequestCard pr={item.pr} />
      )}
    </div>
  )
}

export function Conversation({ name, working = false, scrollToEndRef, onReply, onRetryMessage, composerInset = 0, onOpenWork }: ConversationProps) {
  const { listRef, following, showJump, onScroll, scrollToEnd, pauseFollow, initialScrollOffset } = useTimelineFollow('tot-conversation')
  const built = useTimelineRows()
  const activity = useStoreSelector(state => chatActivityPhase(working, state.echoes, state.work))
  // The working line is its own row after the turn, as in T3, so it never resizes a message row.
  const rows = useMemo(() => activity ? [...built, ...ACTIVITY_ROWS] : built, [activity, built])
  // T3's new-turn anchor: when a run starts for the reader's message, that message settles under the
  // header and the list reserves the space below it. The reply streams into that space, and rows that
  // come and go beneath it (the working line, activity) change the reserved space, not the scroll position.
  const conversationRef = useRef<HTMLElement | null>(null)
  const liveRun = useStoreSelector(state => state.thread.runs.at(-1))
  const [anchor, setAnchor] = useState<{ messageId: string; offset: number } | null>(null)
  const observedRun = useRef<string | null>(null)
  useEffect(() => {
    if (!liveRun || liveRun.status === 'queued' || liveRun.id === observedRun.current) return
    observedRun.current = liveRun.id
    if (!following || !liveRun.userMessageId || liveRun.restored) return
    const header = conversationRef.current?.querySelector<HTMLElement>('.tot-conversation-start')?.offsetHeight ?? 0
    setAnchor({ messageId: liveRun.userMessageId, offset: Math.max(ANCHOR_OFFSET, header - ANCHOR_OFFSET) })
  }, [liveRun, following])
  const anchorIndex = anchor ? rows.findIndex(row => row.kind === 'message' && row.user && row.messageId === anchor.messageId) : -1
  const positionedAnchor = useRef<string | null>(null)
  const positionAnchor = useStableCallback(({ anchorIndex: index }: { anchorIndex: number | undefined }) => {
    if (!anchor || !following || index === undefined || positionedAnchor.current === anchor.messageId) return
    positionedAnchor.current = anchor.messageId
    void listRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0, viewOffset: anchor.offset })
  })
  const anchoredEndSpace = useMemo(() => anchor && anchorIndex >= 0 ? { anchorIndex, anchorOffset: anchor.offset, onReady: positionAnchor } : undefined, [anchor, anchorIndex, positionAnchor])
  const followEnd = useStableCallback((animated?: boolean) => { setAnchor(null); scrollToEnd(animated) })
  scrollToEndRef.current = followEnd
  // Older pages the reader loaded are dropped from the top only once they are back at the end.
  const store = useTotStore()
  const retained = useStoreSelector(state => state.messages.length)
  useEffect(() => { if (following && retained > RETAINED_MESSAGES) store.trimHistory() }, [following, retained, store])
  const previousInset = useRef(composerInset)
  useLayoutEffect(() => {
    if (previousInset.current !== composerInset && following) {
      // Align the resized footer before paint; LegendList's end scroll commits later.
      const node = listRef.current?.getScrollableNode()
      if (node) node.scrollTop = node.scrollHeight
    }
    previousInset.current = composerInset
  }, [composerInset, following, listRef])
  const [highlightedMessage, setHighlightedMessage] = useState<string | null>(null)
  const jumpSequence = useRef(0)
  const rowsRef = useRef(rows)
  useEffect(() => { rowsRef.current = rows }, [rows])
  // LegendList reorders row nodes after scrolling settles; moving a focused node blurs it.
  // While the jump highlight shows, focus returns to the target unless the reader moved it.
  const jumpFocus = useRef<{ id: string; until: number } | null>(null)
  const keepJumpFocus = (event: FocusEvent<HTMLElement>) => {
    const jump = jumpFocus.current
    if (!jump || event.relatedTarget || performance.now() > jump.until || (event.target as HTMLElement).dataset.messageId === undefined) return
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return
      conversationRef.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(jump.id)}"], [data-message-aliases~="${CSS.escape(jump.id)}"]`)?.focus({ preventScroll: true })
    })
  }
  useEffect(() => () => { jumpSequence.current++ }, [])
  useEffect(() => {
    if (!highlightedMessage) return
    const timer = setTimeout(() => setHighlightedMessage(null), HIGHLIGHT_MS)
    return () => clearTimeout(timer)
  }, [highlightedMessage])

  // The readable band is the scroll viewport minus the floating header (the list's own start
  // spacer) and the measured composer overlay. A jump target lands a third of the way into that
  // band, or at its top with breathing room when it is taller than the band.
  const landJumpTarget = (target: HTMLElement) => {
    const node = listRef.current?.getScrollableNode()
    if (!node || !target.isConnected) return
    const view = node.getBoundingClientRect()
    const header = conversationRef.current?.querySelector<HTMLElement>('.tot-conversation-start')?.offsetHeight ?? 0
    const top = view.top + Math.max(0, header - JUMP_BREATHING_ROOM)
    const bottom = view.bottom - composerInset - JUMP_BREATHING_ROOM
    const box = target.getBoundingClientRect()
    const room = bottom - top - 2 * JUMP_BREATHING_ROOM
    const desired = top + JUMP_BREATHING_ROOM + (box.height < room ? (room - box.height) / 3 : 0)
    node.scrollTop += box.top - desired
  }

  // Jumps to one exact message: a user message, or one child of a grouped response.
  const jumpToMessage = useStableCallback(async (id: string) => {
    const index = rowsRef.current.findIndex(row => row.kind === 'message' && (row.messageId === id || row.updateIds?.includes(id)))
    if (index < 0 || !listRef.current) return
    const sequence = ++jumpSequence.current
    pauseFollow()
    // Let live-follow turn off before asking the virtual list to materialize the exact row.
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    if (sequence !== jumpSequence.current) return
    // LegendList can finish positioning before its scroll promise settles. Focus the
    // materialized row directly rather than waiting on that promise indefinitely.
    void listRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0.35 })
    const find = () => Array.from(conversationRef.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? []).find(node => node.dataset.messageId === id || node.dataset.messageAliases?.split(' ').includes(id))
    for (let attempt = 0; attempt < 24 && sequence === jumpSequence.current; attempt++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      if (!find()) continue
      // Landing scrolls, and scrolling can recycle row nodes, so land twice (the second pass after
      // newly materialized rows settle their measured size) and focus the node that remains.
      for (let pass = 0; pass < 2 && sequence === jumpSequence.current; pass++) {
        const node = find()
        if (node) landJumpTarget(node)
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      }
      const target = find()
      if (!target || sequence !== jumpSequence.current) return
      target.focus({ preventScroll: true })
      jumpFocus.current = { id, until: performance.now() + HIGHLIGHT_MS }
      setHighlightedMessage(target.dataset.messageId ?? id)
      return
    }
  })

  const handlers = useMemo<RowHandlers>(() => ({ onJumpToMessage: jumpToMessage, onReply, onRetryMessage, onOpenWork }), [jumpToMessage, onReply, onRetryMessage, onOpenWork])
  const since = useStoreSelector(state => { const run = state.thread.runs.at(-1); return (run?.workId && state.workById.get(run.workId)?.created_at) || state.echoes.at(-1)?.created_at || null })
  const extraData = useMemo<ListExtra>(() => ({ handlers, highlighted: highlightedMessage, activity, name, since }), [handlers, highlightedMessage, activity, name, since])

  return (
    <section ref={conversationRef} onBlur={keepJumpFocus} aria-label={`Conversation with ${name}`} className="relative flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
      <LegendList<Row>
        ref={listRef}
        data={rows}
        extraData={extraData}
        keyExtractor={rowKey}
        getItemType={rowType}
        renderItem={renderRow}
        estimatedItemSize={90}
        initialScrollOffset={initialScrollOffset}
        initialScrollAtEnd={initialScrollOffset === undefined}
        maintainScrollAtEnd={following && !anchoredEndSpace ? MAINTAIN_SCROLL_AT_END : false}
        {...(anchoredEndSpace ? { anchoredEndSpace } : {})}
        maintainScrollAtEndThreshold={1}
        maintainVisibleContentPosition={MAINTAIN_VISIBLE_CONTENT_POSITION}
        onScroll={onScroll}
        className="h-full min-h-0 overflow-x-hidden overscroll-y-contain [overflow-anchor:none]"
        ListHeaderComponent={CONVERSATION_START}
        ListFooterComponent={<div style={{ height: composerInset + 16 }} />}
      />
      <Button
        style={{ bottom: composerInset + 12 }}
        variant="secondary"
        size="sm"
        onClick={() => followEnd(true)}
        onPointerDown={event => { if (event.button === 0 && document.activeElement?.id === 'composer') event.preventDefault() }}
        tabIndex={showJump ? 0 : -1}
        aria-hidden={!showJump}
        className={cn(
          'absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border shadow-sm transition-[opacity,translate] duration-200',
          showJump ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-2 opacity-0',
        )}
      >
        <ArrowDownIcon data-icon="inline-start" />
        Jump to latest
      </Button>
      </div>

    </section>
  )
}

/** The top of the list: the header spacer, and "Load earlier" while the service has older messages. */
function ConversationStart() {
  const store = useTotStore()
  const history = useStoreSelector(state => state.history, shallowEqual)
  return (
    <div className="tot-conversation-start flex flex-col justify-end">
      {(history.hasOlder || history.error) && (
        <div className="flex items-center justify-center gap-2 px-5 pb-3">
          <Button variant="ghost" size="sm" disabled={history.loading || !history.hasOlder} onClick={() => void store.loadEarlier()}
            onPointerDown={event => { if (event.button === 0 && document.activeElement?.id === 'composer') event.preventDefault() }}>
            {history.loading ? <Spinner data-icon="inline-start" /> : null}
            {history.loading ? 'Loading earlier messages…' : 'Load earlier messages'}
          </Button>
          {history.error && <span role="alert" className="text-ui-xs text-destructive">{history.error}</span>}
        </div>
      )}
    </div>
  )
}
const CONVERSATION_START = <ConversationStart />

function WorkingLine({ phase, since }: { phase: ChatActivityPhase; since: string | null }) {
  if (phase === 'queued') return <p role="status" className="w-fit text-sm font-medium text-muted-foreground">Waiting to start…</p>
  return <p role="status" className="w-fit text-sm font-medium text-muted-foreground tabular-nums">{since ? <>Working for <WorkingTimer since={since} /></> : 'Working…'}</p>
}

/** T3's working timer: whole seconds since the turn started, updated in place once a second. */
function WorkingTimer({ since }: { since: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const update = () => { if (ref.current) ref.current.textContent = elapsedLabel(since) }
    update()
    const timer = setInterval(update, 1000)
    return () => clearInterval(timer)
  }, [since])
  return <span ref={ref}>{elapsedLabel(since)}</span>
}
function elapsedLabel(since: string) {
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

function InlineActivity({ items, settled }: { items: Activity[]; settled: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const failedCount = items.filter(activityFailed).length
  const live = !settled && items.findLast(activityRunning)
  const rows = <WorkLogList>{items.map(item => {
    const running = !settled && activityRunning(item)
    const failed = activityFailed(item)
    const Icon = failed ? AlertCircleIcon : item.type === 'reasoning' ? BrainIcon : item.type === 'command_execution' ? TerminalIcon : CheckIcon
    const title = item.type === 'reasoning' && !running ? 'Thought' : chatActivityLabel(item)
    return <WorkLogRow key={item.itemId} data-thread-activity={item.itemId}
      icon={running ? <Spinner /> : <Icon className={cn('size-3.5', failed && 'text-destructive')} />}
      label={<span title={item.title} className={cn(failed && 'text-destructive')}>{title}</span>}
      trailing={failed ? <span className="text-xs text-destructive">Failed</span> : running ? <span className="text-xs text-muted-foreground">Running</span> : undefined} />
  })}</WorkLogList>
  if (items.length < 2) return rows
  return <div className="min-w-0">
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}
      className="flex min-h-8 w-full items-center gap-2 rounded-md text-left text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {live ? <Spinner /> : <WrenchIcon className="size-3.5 shrink-0" />}
      <span className="min-w-0 truncate">{live ? chatActivityLabel(live) : `${items.length} activity steps`}</span>
      {failedCount > 0 && <span className="text-xs text-destructive">{failedCount} failed</span>}
      <ChevronRightIcon className={cn('size-3.5 shrink-0 transition-transform', expanded && 'rotate-90')} />
    </button>
    {expanded && <div className="pl-1">{rows}</div>}
  </div>
}

function ChatWorkLog({ workId }: { workId: string }) {
  const work = useWork(workId)
  return <><InlineActivity items={work?.threadActivity ?? []} settled={!work || terminalStatuses.has(work.status)} /><TurnError work={work} /></>
}

// Match T3's inline error work-log row; old turn failures do not occupy the composer.
function TurnError({ work }: { work?: Work }) {
  if (!work?.error) return null
  return <WorkLogRow wrapLabel icon={<AlertCircleIcon className="size-4 text-destructive" />} label={<span className="text-destructive">{work.error}</span>} />
}

// A jump target is marked on its own bubble, media or text as a box shadow, so nothing reflows.
// Each mark reaches at most 6px past its element, within the row's 8px top padding.
const JUMP_BREATHING_ROOM = 24
const HIGHLIGHT_MS = 2400
const highlightRing = 'ring-2 ring-primary/55 ring-offset-2 ring-offset-background motion-safe:transition-shadow motion-safe:duration-300'
// Bubbleless text gets a soft wash that extends just past the words rather than a hard outline.
const highlightWash = 'rounded-md bg-primary/10 shadow-[0_0_0_6px_color-mix(in_oklab,var(--primary)_10%,transparent)] motion-safe:transition-[background-color,box-shadow] motion-safe:duration-300'

/** One compact reference to an exact earlier message; jumps to it. */
function ReferenceChip({ target, label, onJump, className }: { target: ChatMessage; label: string; onJump: (id: string) => void; className?: string }) {
  return (
    <button type="button" onClick={() => onJump(target.id)} aria-label={`${label}: ${excerpt(target).slice(0, 120)}`} title={label}
      className={cn('flex max-w-[min(100%,32rem)] min-w-0 items-center min-h-8 [@media(hover:none)]:min-h-11 gap-2 rounded-md px-1 text-left text-xs leading-4 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-2', className)}>
      <CornerLeftUpIcon className="size-3 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{excerpt(target)}</span>
    </button>
  )
}

type ChatRowProps = { messageId: string; updateIds?: readonly string[]; showRequest?: boolean; highlighted: string | null; name: string; onJumpToMessage: (id: string) => void; onReply: (message: ChatMessage, kind?: 'message' | 'group') => void; onRetryMessage?: (id: string) => void; onOpenWork?: (workId: string) => void }


function UserDelivery({ message, onRetry }: { message: ChatMessage; onRetry?: (id: string) => void }) {
  if (message.delivery?.phase === 'unconfirmed') return <span role="status" title={message.delivery.error}>Not confirmed in T3</span>
  if (message.delivery?.reason) return <span role="status" title={message.delivery.reason}>Queued</span>
  if (!message.localDelivery || message.localDelivery === 'accepted') return <time dateTime={message.created_at} title={new Date(message.created_at).toLocaleString()}>{relativeTime(message.created_at)}</time>
  if (message.localDelivery !== 'unconfirmed') return null
  return <>
    <span role="status" title={message.localError}>Not confirmed</span>
    <button type="button" className="rounded px-1 underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring" onClick={() => onRetry?.(message.localRequestId ?? message.id)} aria-label="Retry this unconfirmed message">Retry</button>
  </>
}

function replyChipLabel(kind: string | undefined, name: string) {
  return kind === 'group' ? `Replying to ${name}’s whole response` : `Replying to ${name}’s update`
}

function UserChatRow({ message, highlighted, name, onJumpToMessage, onRetryMessage }: ChatRowProps & { message: ChatMessage }) {
  const repliedTo = useMessage(message.reply_to_message_id ?? '')
  const marked = highlighted === message.id
  return (
    <Message align="end">
      <MessageContent>
        {repliedTo && <ReferenceChip target={repliedTo} label={replyChipLabel(message.reply_to?.kind, name)} onJump={onJumpToMessage} className="self-end focus-visible:ring-offset-background" />}
        <MessageAttachments message={message} highlighted={marked} />
        {message.text.trim() && <Bubble variant="tinted" align="end" className="max-w-[85%] sm:max-w-[75%]">
          <BubbleContent className={cn('rounded-2xl rounded-br-md px-4 py-2.5 text-[0.95rem] leading-relaxed whitespace-pre-wrap', marked && highlightRing)}>{message.text}</BubbleContent>
        </Bubble>}
        <MessageFooter className={cn('flex-wrap gap-2', message.localDelivery !== 'unconfirmed' && !message.delivery?.reason && message.delivery?.phase !== 'unconfirmed' && 'opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100')}>
          <UserDelivery message={message} onRetry={onRetryMessage} />
        </MessageFooter>
      </MessageContent>
    </Message>
  )
}

function ResponseReply({ latest, message, name, onReply, onOpenWork }: { latest?: ChatMessage; message: ChatMessage; name: string; onReply: ChatRowProps['onReply']; onOpenWork?: (workId: string) => void }) {
  const work = useWork(message.work_id)
  if (!latest) return null
  const whole = Boolean(message.work_id)
  const target = whole ? message : latest
  const kind = whole ? 'group' : 'message'
  const workId = message.work_id
  return (
    <MessageFooter className="tot-response-action -mt-1 self-start px-0">
      {work?.kind === 'assignment' && workId && onOpenWork && (
        <button type="button" onClick={() => onOpenWork(workId)} aria-label={`Open the assignment behind ${name}’s response`} title="Open the assignment in the work area"
          className="-ml-1.5 flex min-h-7 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 [@media(hover:none)]:min-h-11">
          <FlagIcon className="size-3.5" aria-hidden />Assignment
        </button>
      )}
      <button type="button" onClick={() => onReply(target, kind)} aria-label={whole ? `Reply to ${name}’s whole response` : `Reply to ${name}’s message`} title={whole ? 'Reply to the whole response' : 'Reply to this message'}
        className="-ml-1.5 flex min-h-7 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 [@media(hover:none)]:min-h-11">
        <ReplyIcon className="size-3.5" aria-hidden />Reply
      </button>
    </MessageFooter>
  )
}

// Byte-identical text-only copies of one update are shown once. The terminal response wins so the
// answer keeps its marker; the folded IDs stay addressable through data-message-aliases.
function responseChildren(message: ChatMessage, updates?: ChatMessage[]) {
  const list = updates ?? [message]
  const textOnly = (update: ChatMessage) => !update.artifacts?.length && !update.photos?.length
  const kept = new Map<string, ChatMessage>()
  const aliases = new Map<string, string[]>()
  for (const update of list) {
    if (!textOnly(update) || update.streaming) continue
    const previous = kept.get(update.text)
    if (!previous) { kept.set(update.text, update); continue }
    const [winner, folded] = update.response_event_at && !previous.response_event_at ? [update, previous] : [previous, update]
    kept.set(update.text, winner)
    aliases.set(winner.id, [...(aliases.get(previous.id) ?? []), ...(aliases.get(update.id) ?? []), folded.id])
  }
  const children = list.filter(update => !textOnly(update) || update.streaming || kept.get(update.text) === update)
  return { children, aliases }
}

type ResponsePart =
  | { kind: 'progress'; key: string; updates: ChatMessage[] }
  | { kind: 'answer'; key: string; message: ChatMessage }
  | { kind: 'visual'; key: string; message: ChatMessage }
  | { kind: 'work-log'; key: string; items: Activity[] }

// Answers are the messages the backend recorded as a work's terminal response. Older saved
// responses without that marker present their last settled prose once the work has settled.
// Commentary and public activity retain their order within the native response.
function responseParts(children: ChatMessage[], settled: boolean, activity: Activity[]): ResponsePart[] {
  const finals = children.filter(child => child.response_event_at && !child.streaming)
  const fallback = settled ? [...children].reverse().find(child => !child.streaming && (child.text.trim() || child.photos?.length)) : undefined
  const answers = new Set(finals.length ? finals.map(child => child.id) : fallback ? [fallback.id] : [])
  const parts: ResponsePart[] = []
  for (const entry of responseTimeline(children, activity)) {
    if (entry.kind === 'activity') {
      const last = parts.at(-1)
      if (last?.kind === 'work-log') last.items.push(entry.activity)
      else parts.push({ kind: 'work-log', key: `work-log:${entry.activity.itemId}`, items: [entry.activity] })
      continue
    }
    for (const segment of responseSegments([entry.message])) {
      if (segment.kind === 'visual') { parts.push(segment); continue }
      for (const update of segment.updates) {
        const last = parts.at(-1)
        if (answers.has(update.id)) parts.push({ kind: 'answer', key: `answer:${update.id}`, message: update })
        else if (last?.kind === 'progress') last.updates.push(update)
        else parts.push({ kind: 'progress', key: `progress:${update.id}`, updates: [update] })
      }
    }
  }
  return parts
}

const proseWidth = 'w-fit max-w-[min(100%,42rem)] self-start'
const answerWidth = 'w-fit max-w-[min(100%,42rem)] self-start'

function AssistantChatRow({ message, updates, showRequest, highlighted, name, onJumpToMessage, onReply, onOpenWork }: ChatRowProps & { message: ChatMessage; updates?: ChatMessage[] }) {
  const work = useWork(message.work_id)
  // A request's durable user-message ID is its work ID; it counts only once it has content.
  const request = useRequestMessage(showRequest && work?.source?.backend !== 'tot-t3' ? message.work_id : null)
  const original = request && messageHasContent(request) ? request : undefined
  const { children, aliases } = responseChildren(message, updates)
  const latest = [...children].reverse().find(child => !child.streaming)
  const settled = !work || terminalStatuses.has(work.status)
  const parts = responseParts(children, settled, work?.threadActivity ?? [])
  // Work responses offer an exact reply on every settled update; a plain message's Reply is already exact.
  const exact = Boolean(message.work_id)
  const source = (update: ChatMessage) => ({ 'data-message-id': update.id, 'data-message-aliases': aliases.get(update.id)?.join(' '), tabIndex: -1 })
  const updateReply = (update: ChatMessage, label: string, aside = true) => exact && !update.streaming && (
    <button type="button" onClick={() => onReply(update, 'message')} aria-label={`${label}: ${excerpt(update).slice(0, 80)}`} title={label}
      className={cn('tot-update-action mt-1 -mb-1 flex min-h-6 w-fit shrink-0 items-center gap-1 self-end rounded-md px-1.5 text-ui-2xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 [@media(hover:none)]:min-h-11', aside && 'tot-update-action-aside')}>
      <ReplyIcon className="size-3" aria-hidden /><span className="tot-update-label">Reply to update</span>
    </button>
  )
  return (
    <Message>
      <MessageContent className="tot-response gap-2.5">
        {original && <ReferenceChip target={original} label="Jump to your request" onJump={onJumpToMessage} className="-mb-1 max-w-[min(100%,38rem)] self-start text-ui-2xs" />}
        {parts.map(part => part.kind === 'work-log' ? (
          <InlineActivity key={part.key} items={part.items} settled={settled} />
        ) : part.kind === 'visual' ? (
          <div key={part.key} {...source(part.message)} data-slot="chat-visual" className={cn('tot-response-update flex w-full min-w-0 flex-col outline-none', highlighted === part.message.id && highlightRing)}>
            {part.message.artifacts?.map(artifact => <ArtifactFrame key={artifact.id} artifact={artifact} />)}
            {updateReply(part.message, 'Reply to this visual update', false)}
          </div>
        ) : part.kind === 'progress' ? (
          <div key={part.key} className={cn(proseWidth, 'flex min-w-0 flex-col items-start gap-4')}>
            {part.updates.map(update => (
              <div key={update.id} {...source(update)}
                className={cn('tot-response-update relative flex w-fit max-w-full min-w-0 flex-col rounded-sm outline-none', highlighted === update.id && highlightWash)}>
                <MessageAttachments message={update} />
                <Markdown text={update.text} messageId={update.id} streaming={update.streaming} className="text-[0.9375rem] text-foreground" />
                {updateReply(update, 'Reply to this update')}
              </div>
            ))}
          </div>
        ) : (
          // Tot's answer reads as inline agent output, as in a T3 thread: no bubble, full text color.
          <div key={part.key} {...source(part.message)} data-slot="chat-answer"
            className={cn(answerWidth, 'tot-response-update relative flex min-w-0 flex-col gap-1 outline-none', highlighted === part.message.id && highlightWash)}>
            <MessageAttachments message={part.message} />
            <Markdown text={part.message.text} messageId={part.message.id} streaming={part.message.streaming} className="text-[0.9375rem] text-foreground" />
            {updateReply(part.message, 'Reply to this update')}
          </div>
        ))}
        <TurnError work={work} />
        <ResponseReply latest={latest} message={message} name={name} onReply={onReply} onOpenWork={onOpenWork} />
      </MessageContent>
    </Message>
  )
}

const ChatRow = memo(function ChatRow(props: ChatRowProps) {
  probe('ChatRow', props.messageId)
  const messages = useMessages(props.updateIds ?? [props.messageId])
  const message = messages[0]
  if (!message) return null
  if (message.role === 'user') return <UserChatRow {...props} message={message} />
  return <AssistantChatRow {...props} message={message} updates={props.updateIds ? messages as ChatMessage[] : undefined} />
})

// Images show as the picture itself at a readable size; the name stays in the accessible label and the
// expanded view. Other files keep the compact attachment chip.
function MessageAttachments({ message, highlighted }: { message: ChatMessage; highlighted?: boolean }) {
  if (!message.photos?.length) return null
  const images = message.photos.filter(photo => photo.type !== 'file')
  return <div data-slot="message-attachments" className={cn('flex min-w-0 max-w-full flex-wrap gap-2 py-1', message.role === 'user' && 'justify-end')}>
    {message.photos.map(photo => photo.type === 'file' ? <Attachment key={photo.id} orientation="vertical" size="sm" className={cn(highlighted && highlightRing)}>
      <AttachmentMedia variant="icon"><PaperclipIcon /></AttachmentMedia>
      <span className="max-w-48 truncate px-2 py-1 text-xs">{photo.name}</span>
      <AttachmentTrigger asChild><ResourceLink href={photo.url} target="_blank" rel="noreferrer" aria-label={`Open ${photo.name}`} /></AttachmentTrigger>
    </Attachment> : <ChatImage key={photo.id} url={photo.url} alt={photo.name} size={images.length > 1 ? 'grid' : 'single'} className={cn(highlighted && highlightRing)} />)}
  </div>
}
