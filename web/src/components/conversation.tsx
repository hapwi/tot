import { ResourceLink } from '@/hooks/use-resource-url'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { LegendList } from '@legendapp/list/react'
import { ArrowDownIcon, CornerLeftUpIcon, PaperclipIcon, ReplyIcon } from 'lucide-react'

import { relativeTime, terminalStatuses, type ChatMessage, type ReleaseEvent, type TotState, type Work } from '@/lib/api'
import { cn } from '@/lib/utils'
import { MAINTAIN_SCROLL_AT_END, MAINTAIN_VISIBLE_CONTENT_POSITION, useTimelineFollow } from '@/hooks/use-timeline-follow'
import { Button } from '@/components/ui/button'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Marker, MarkerContent } from '@/components/ui/marker'
import { Message, MessageContent, MessageFooter } from '@/components/ui/message'
import { Markdown } from '@/components/markdown'
import { ArtifactFrame, ImageView } from '@/components/chat-media'
import { PullRequestCard } from '@/components/pull-request-card'
import { isShippedRelease, ReleaseCard } from '@/components/release-card'
import { excerpt } from '@/lib/excerpt'
import { messageHasContent, replyTarget, responseSegments } from '@/lib/thread-presentation'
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
  | { kind: 'message'; key: string; message: ChatMessage; updates?: ChatMessage[]; showRequest?: boolean }
  | { kind: 'pr'; key: string; pr: NonNullable<TotState['pullRequests']>[number] }
  | { kind: 'release'; key: string; release: ReleaseEvent }

type Entry = { key: string; order: number; messages: ChatMessage[]; release?: ReleaseEvent }
const time = (value?: string | null) => { const parsed = Date.parse(value ?? ''); return Number.isFinite(parsed) ? parsed : undefined }

// One response group per durable request (work_id), across worker returns and coordinator runs.
// Its children keep storage order; the group sits at its final response event once T3 work actually
// finished, otherwise at its first reply. Polls and streaming never move it. Keys are stable so
// LegendList keeps measured sizes, and day markers follow the presented order.
// A verified release receipt is its own row at its shipped time, keyed by its durable ID,
// so a reload or reconnect that repeats it never adds a second card.
function buildRows(messages: ChatMessage[], prs: TotState['pullRequests'], releases: TotState['releases']): Row[] {
  const entries: Entry[] = []
  const groups = new Map<string, Entry>()
  messages.filter(messageHasContent).forEach((message, order) => {
    if (message.role !== 'assistant' || !message.work_id) { entries.push({ key: `message:${message.id}`, order, messages: [message] }); return }
    const key = `response:${message.work_id}`
    let group = groups.get(key)
    if (!group) { group = { key, order, messages: [] }; groups.set(key, group); entries.push(group) }
    group.messages.push(message)
  })
  const shipped = new Map<string, ReleaseEvent>()
  for (const release of releases ?? []) if (isShippedRelease(release) && !shipped.has(release.id)) shipped.set(release.id, release)
  for (const release of shipped.values()) entries.push({ key: `release:${release.id}`, order: messages.length + entries.length, messages: [], release })
  const position = (entry: Entry) => Math.max(-Infinity, ...entry.messages.map(message => time(message.response_event_at) ?? -Infinity)) as number
  const messageAt = (entry: Entry) => { const final = position(entry); return Number.isFinite(final) ? final : time(entry.messages[0].created_at) ?? 0 }
  // A receipt sits at its shipped time, but never above the response that reported its work.
  const at = (entry: Entry) => {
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
    if (entry.release) { rows.push({ kind: 'release', key: entry.key, release: entry.release }); continue }
    const [message] = entry.messages
    const grouped = message.role === 'assistant' && Boolean(message.work_id)
    // The request is referenced only when it is not the row directly above the response.
    const showRequest = grouped && before?.messages[0]?.id !== message.work_id
    rows.push({ kind: 'message', key: entry.key, message, updates: grouped ? entry.messages : undefined, showRequest })
    if (message.role === 'assistant' && message.work_id) for (const pr of prs ?? []) if (pr.workId === message.work_id) rows.push({ kind: 'pr', key: `pr:${pr.id}`, pr })
  }
  return rows
}

type ConversationProps = {
  state: TotState
  name: string
  /** Receives the follow-to-end action so the composer can pin the view on the user's own send. */
  scrollToEndRef: RefObject<((animated?: boolean) => void) | null>
  /** Starts a direct reply to one exact assistant message. */
  onReply: (message: ChatMessage, kind?: 'message' | 'group') => void
  onRetryMessage?: (id: string) => void
  composerInset?: number
}

export function Conversation({ state, name, scrollToEndRef, onReply, onRetryMessage, composerInset = 0 }: ConversationProps) {
  const { listRef, following, showJump, onScroll, scrollToEnd, pauseFollow, initialScrollOffset } = useTimelineFollow('tot-conversation')
  const workById = useMemo(() => new Map(state.work.map((w) => [w.id, w])), [state.work])
  const messageById = useMemo(() => new Map(state.messages.map((m) => [m.id, m])), [state.messages])
  const rows = useMemo(() => buildRows(state.messages, state.pullRequests, state.releases), [state.messages, state.pullRequests, state.releases])
  scrollToEndRef.current = scrollToEnd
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
  const rowData = useMemo(() => ({ workById, messageById, highlightedMessage }), [workById, messageById, highlightedMessage])
  const conversationRef = useRef<HTMLElement | null>(null)
  const jumpSequence = useRef(0)
  useEffect(() => () => { jumpSequence.current++ }, [])
  useEffect(() => {
    if (!highlightedMessage) return
    const timer = setTimeout(() => setHighlightedMessage(null), 2400)
    return () => clearTimeout(timer)
  }, [highlightedMessage])

  // Jumps to one exact message: a user message, or one child of a grouped response.
  const jumpToMessage = async (id: string) => {
    const index = rows.findIndex(row => row.kind === 'message' && (row.message.id === id || row.updates?.some(update => update.id === id)))
    if (index < 0 || !listRef.current) return
    const sequence = ++jumpSequence.current
    pauseFollow()
    // Let live-follow turn off before asking the virtual list to materialize the exact row.
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    if (sequence !== jumpSequence.current) return
    // LegendList can finish positioning before its scroll promise settles. Focus the
    // materialized row directly rather than waiting on that promise indefinitely.
    void listRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0.35 })
    for (let attempt = 0; attempt < 24 && sequence === jumpSequence.current; attempt++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const target = Array.from(conversationRef.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? []).find(node => node.dataset.messageId === id || node.dataset.messageAliases?.split(' ').includes(id))
      if (target) {
        target.focus({ preventScroll: true })
        setHighlightedMessage(target.dataset.messageId ?? id)
        return
      }
    }
  }

  const renderItem = ({ item }: { item: Row }) => {
    const user = item.kind === 'message' && item.message.role === 'user'
    return (
      <div data-message-id={user ? item.message.id : undefined} tabIndex={user ? -1 : undefined} className={cn('mx-auto w-full max-w-3xl px-5 outline-none sm:px-6', user ? 'pb-3' : 'pb-6')}>
        {item.kind === 'day' ? (
          <Marker variant="separator" className="text-xs">
            <MarkerContent>{item.label}</MarkerContent>
          </Marker>
        ) : item.kind === 'message' ? (
          <ChatRow message={item.message} updates={item.updates} showRequest={item.showRequest} highlighted={highlightedMessage} work={item.message.work_id ? workById.get(item.message.work_id) : undefined} messageById={messageById} state={state} name={name} onJumpToMessage={jumpToMessage} onReply={onReply} onRetryMessage={onRetryMessage} />
        ) : item.kind === 'release' ? (
          <ReleaseCard release={item.release} />
        ) : (
          <PullRequestCard pr={item.pr} />
        )}
      </div>
    )
  }

  return (
    <section ref={conversationRef} aria-label={`Conversation with ${name}`} className="relative flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
      <LegendList<Row>
        ref={listRef}
        data={rows}
        extraData={rowData}
        keyExtractor={(row) => row.key}
        renderItem={renderItem}
        estimatedItemSize={90}
        initialScrollOffset={initialScrollOffset}
        initialScrollAtEnd={initialScrollOffset === undefined}
        maintainScrollAtEnd={following ? MAINTAIN_SCROLL_AT_END : false}
        maintainScrollAtEndThreshold={1}
        maintainVisibleContentPosition={MAINTAIN_VISIBLE_CONTENT_POSITION}
        onScroll={onScroll}
        className="h-full min-h-0 overflow-x-hidden overscroll-y-contain scrollbar-thin [overflow-anchor:none]"
        ListHeaderComponent={<div className="tot-conversation-start" />}
        ListFooterComponent={<div style={{ height: composerInset + 16 }} />}
      />
      <Button
        style={{ bottom: composerInset + 12 }}
        variant="secondary"
        size="sm"
        onClick={() => scrollToEnd(true)}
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

// A jump target is marked on its own bubble and media only, as a box-shadow ring, so nothing reflows.
const highlightRing = 'ring-2 ring-primary/55 ring-offset-2 ring-offset-background motion-safe:transition-shadow motion-safe:duration-300'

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

type ChatRowProps = { message: ChatMessage; updates?: ChatMessage[]; showRequest?: boolean; highlighted: string | null; work?: Work; messageById: Map<string, ChatMessage>; state: TotState; name: string; onJumpToMessage: (id: string) => void; onReply: (message: ChatMessage, kind?: 'message' | 'group') => void; onRetryMessage?: (id: string) => void }

function deliveryLabel(delivery: NonNullable<ChatMessage['localDelivery']>) {
  if (delivery === 'sending') return 'Sending…'
  if (delivery === 'unconfirmed') return 'Not confirmed'
  return 'Sent'
}

function UserDelivery({ message, onRetry }: { message: ChatMessage; onRetry?: (id: string) => void }) {
  if (message.delivery?.phase === 'sending') return <span role="status">Sending to T3…</span>
  if (message.delivery?.phase === 'unconfirmed') return <span role="status" title={message.delivery.error}>Not confirmed in T3</span>
  if (message.delivery?.reason) return <span role="status" title={message.delivery.reason}>Sent to T3’s queue</span>
  if (!message.localDelivery) return <time dateTime={message.created_at} title={new Date(message.created_at).toLocaleString()}>{relativeTime(message.created_at)}</time>
  const retry = message.localDelivery === 'unconfirmed'
  return <>
    <span role="status" title={message.localError}>{deliveryLabel(message.localDelivery)}</span>
    {retry && <button type="button" className="rounded px-1 underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring" onClick={() => onRetry?.(message.localRequestId ?? message.id)} aria-label="Retry this unconfirmed message">Retry</button>}
  </>
}

function replyChipLabel(kind: string | undefined, name: string) {
  return kind === 'group' ? `Replying to ${name}’s whole response` : `Replying to ${name}’s update`
}

function UserChatRow({ message, highlighted, messageById, name, onJumpToMessage, onRetryMessage }: ChatRowProps) {
  const repliedTo = message.reply_to_message_id ? messageById.get(message.reply_to_message_id) : undefined
  const marked = highlighted === message.id
  return (
    <Message align="end">
      <MessageContent>
        {repliedTo && <ReferenceChip target={repliedTo} label={replyChipLabel(message.reply_to?.kind, name)} onJump={onJumpToMessage} className="self-end focus-visible:ring-offset-background" />}
        <MessageAttachments message={message} highlighted={marked} />
        {message.text.trim() && <Bubble variant="tinted" align="end" className="max-w-[85%] sm:max-w-[75%]">
          <BubbleContent className={cn('rounded-2xl rounded-br-md px-4 py-2.5 text-[0.95rem] leading-relaxed whitespace-pre-wrap', marked && highlightRing)}>{message.text}</BubbleContent>
        </Bubble>}
        <MessageFooter className={cn('flex-wrap gap-2', !message.localDelivery && !message.delivery?.reason && !['sending', 'unconfirmed'].includes(message.delivery?.phase ?? '') && 'opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100')}>
          <UserDelivery message={message} onRetry={onRetryMessage} />
        </MessageFooter>
      </MessageContent>
    </Message>
  )
}

function ResponseReply({ latest, message, name, onReply }: { latest?: ChatMessage; message: ChatMessage; name: string; onReply: ChatRowProps['onReply'] }) {
  if (!latest) return null
  const whole = Boolean(message.work_id)
  const target = whole ? message : latest
  const kind = whole ? 'group' : 'message'
  return (
    <MessageFooter className="tot-response-action -mt-1 self-start px-0">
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

// Answers are the messages the backend recorded as a work's terminal response. Older saved
// responses without that marker present their last settled prose once the work has settled.
// Everything else is progress: kept in full, in order, but quieter than the answer.
function responseParts(children: ChatMessage[], settled: boolean): ResponsePart[] {
  const finals = children.filter(child => child.response_event_at && !child.streaming)
  const fallback = settled ? [...children].reverse().find(child => !child.streaming && (child.text.trim() || child.photos?.length)) : undefined
  const answers = new Set(finals.length ? finals.map(child => child.id) : fallback ? [fallback.id] : [])
  const parts: ResponsePart[] = []
  for (const segment of responseSegments(children)) {
    if (segment.kind === 'visual') { parts.push(segment); continue }
    for (const update of segment.updates) {
      const last = parts.at(-1)
      if (answers.has(update.id)) parts.push({ kind: 'answer', key: `answer:${update.id}`, message: update })
      else if (last?.kind === 'progress') last.updates.push(update)
      else parts.push({ kind: 'progress', key: `progress:${update.id}`, updates: [update] })
    }
  }
  return parts
}

const proseWidth = 'w-fit max-w-[min(100%,38rem)] self-start'

function AssistantChatRow({ message, updates, showRequest, highlighted, work, state, name, onJumpToMessage, onReply }: ChatRowProps) {
  const original = showRequest ? replyTarget(state.messages, work?.id ?? message.work_id ?? undefined) : undefined
  const { children, aliases } = responseChildren(message, updates)
  const latest = [...children].reverse().find(child => !child.streaming)
  const parts = responseParts(children, !work || terminalStatuses.has(work.status))
  // Work responses offer an exact reply on every settled update; a plain message's Reply is already exact.
  const exact = Boolean(message.work_id)
  const source = (update: ChatMessage) => ({ 'data-message-id': update.id, 'data-message-aliases': aliases.get(update.id)?.join(' '), tabIndex: -1 })
  const updateReply = (update: ChatMessage, label: string, aside = true) => exact && !update.streaming && (
    <button type="button" onClick={() => onReply(update, 'message')} aria-label={`${label}: ${excerpt(update).slice(0, 80)}`} title={label}
      className={cn('tot-update-action mt-1 -mb-1 flex min-h-6 w-fit shrink-0 items-center gap-1 self-end rounded-md px-1.5 text-[0.6875rem] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 [@media(hover:none)]:min-h-11', aside && 'tot-update-action-aside')}>
      <ReplyIcon className="size-3" aria-hidden /><span className="tot-update-label">Reply to update</span>
    </button>
  )
  return (
    <Message>
      <MessageContent className="tot-response gap-2.5">
        {original && <ReferenceChip target={original} label="Jump to your request" onJump={onJumpToMessage} className="-mb-1 max-w-[min(100%,38rem)] self-start text-[0.6875rem]" />}
        {parts.map(part => part.kind === 'visual' ? (
          <div key={part.key} {...source(part.message)} data-slot="chat-visual" className={cn('tot-response-update flex w-full min-w-0 flex-col outline-none', highlighted === part.message.id && highlightRing)}>
            {part.message.artifacts?.map(artifact => <ArtifactFrame key={artifact.id} artifact={artifact} />)}
            {updateReply(part.message, 'Reply to this visual update', false)}
          </div>
        ) : part.kind === 'progress' ? (
          <div key={part.key} className={cn(proseWidth, 'flex min-w-0 flex-col items-start gap-4 border-l-2 border-border py-0.5 pr-4 pl-3.5')}>
            {part.updates.map(update => (
              <div key={update.id} {...source(update)}
                className={cn('tot-response-update relative flex w-fit max-w-full min-w-0 flex-col rounded-sm outline-none', highlighted === update.id && 'ring-2 ring-primary/45 ring-offset-4 ring-offset-background motion-safe:transition-shadow')}>
                <MessageAttachments message={update} />
                <Markdown text={update.text} messageId={update.id} streaming={update.streaming} className="text-muted-foreground" />
                {updateReply(update, 'Reply to this update')}
              </div>
            ))}
          </div>
        ) : (
          <Bubble key={part.key} variant="secondary" className={cn(proseWidth, 'gap-1')}>
            <BubbleContent {...source(part.message)}
              className={cn('tot-response-update relative flex w-full flex-col overflow-visible rounded-2xl rounded-tl-md px-4 py-3 text-left outline-none', highlighted === part.message.id && 'ring-2 ring-primary/45 ring-offset-2 ring-offset-background motion-safe:transition-shadow')}>
              <MessageAttachments message={part.message} />
              <Markdown text={part.message.text} messageId={part.message.id} streaming={part.message.streaming} />
              {updateReply(part.message, 'Reply to this update')}
            </BubbleContent>
          </Bubble>
        ))}
        <ResponseReply latest={latest} message={message} name={name} onReply={onReply} />
      </MessageContent>
    </Message>
  )
}

function ChatRow(props: ChatRowProps) {
  if (props.message.role === 'user') return <UserChatRow {...props} />
  return <AssistantChatRow {...props} />
}

function MessageAttachments({ message, highlighted }: { message: ChatMessage; highlighted?: boolean }) {
  if (!message.photos?.length) return null
  return <div data-slot="message-attachments" className={cn('flex min-w-0 max-w-full flex-wrap gap-3 py-1', message.role === 'user' && 'justify-end')}>
    {message.photos.map(photo => <Attachment key={photo.id} orientation="vertical" size="sm" className={cn(photo.type === 'file' ? undefined : 'w-52 max-w-full', highlighted && highlightRing)}>
      {photo.type === 'file' ? <AttachmentMedia variant="icon"><PaperclipIcon /></AttachmentMedia> : <ImageView url={photo.url} alt={photo.name} className="block w-full cursor-zoom-in rounded-lg focus-visible:ring-2 focus-visible:ring-ring" imageClassName="max-h-64 w-full object-contain" />}
      <span className="max-w-48 truncate px-2 py-1 text-xs">{photo.name}</span>
      {photo.type === 'file' && <AttachmentTrigger asChild><ResourceLink href={photo.url} target="_blank" rel="noreferrer" aria-label={`Open ${photo.name}`} /></AttachmentTrigger>}
    </Attachment>)}
  </div>
}
