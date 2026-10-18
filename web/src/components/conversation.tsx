import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { LegendList } from '@legendapp/list/react'
import { ArrowDownIcon, CornerLeftUpIcon, PaperclipIcon, ReplyIcon } from 'lucide-react'

import { relativeTime, type ChatMessage, type TotState, type Work } from '@/lib/api'
import { cn } from '@/lib/utils'
import { MAINTAIN_SCROLL_AT_END, MAINTAIN_VISIBLE_CONTENT_POSITION, useTimelineFollow } from '@/hooks/use-timeline-follow'
import { Button } from '@/components/ui/button'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Marker, MarkerContent } from '@/components/ui/marker'
import { Message, MessageContent, MessageFooter } from '@/components/ui/message'
import { Markdown } from '@/components/markdown'
import { ArtifactFrame, ImageView } from '@/components/chat-media'
import { PullRequestCard } from '@/components/pull-request-card'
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
  | { kind: 'message'; key: string; message: ChatMessage; updates?: ChatMessage[] }
  | { kind: 'pr'; key: string; pr: NonNullable<TotState['pullRequests']>[number] }

type Entry = { key: string; order: number; messages: ChatMessage[] }
const time = (value?: string | null) => { const parsed = Date.parse(value ?? ''); return Number.isFinite(parsed) ? parsed : undefined }

// One response group per durable request (work_id), across worker returns and coordinator runs.
// Its children keep storage order; the group sits at its final response event once T3 work actually
// finished, otherwise at its first reply. Polls and streaming never move it. Keys are stable so
// LegendList keeps measured sizes, and day markers follow the presented order.
function buildRows(messages: ChatMessage[], prs: TotState['pullRequests']): Row[] {
  const entries: Entry[] = []
  const groups = new Map<string, Entry>()
  messages.filter(messageHasContent).forEach((message, order) => {
    if (message.role !== 'assistant' || !message.work_id) { entries.push({ key: `message:${message.id}`, order, messages: [message] }); return }
    const key = `response:${message.work_id}`
    let group = groups.get(key)
    if (!group) { group = { key, order, messages: [] }; groups.set(key, group); entries.push(group) }
    group.messages.push(message)
  })
  const position = (entry: Entry) => Math.max(-Infinity, ...entry.messages.map(message => time(message.response_event_at) ?? -Infinity)) as number
  const at = (entry: Entry) => { const final = position(entry); return Number.isFinite(final) ? final : time(entry.messages[0].created_at) ?? 0 }
  entries.sort((a, b) => at(a) - at(b) || a.order - b.order)

  const rows: Row[] = []
  let previousDay: string | undefined
  for (const entry of entries) {
    const day = new Date(at(entry)).toDateString()
    if (day !== previousDay) rows.push({ kind: 'day', key: `day:${day}`, label: dayLabel(new Date(at(entry)).toISOString()) })
    previousDay = day
    const [message] = entry.messages
    rows.push({ kind: 'message', key: entry.key, message, updates: message.role === 'assistant' && message.work_id ? entry.messages : undefined })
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
  const rows = useMemo(() => buildRows(state.messages, state.pullRequests), [state.messages, state.pullRequests])
  scrollToEndRef.current = scrollToEnd
  const previousInset = useRef(composerInset)
  useEffect(() => {
    if (previousInset.current !== composerInset && following) scrollToEnd(false)
    previousInset.current = composerInset
  }, [composerInset, following, scrollToEnd])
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
      const target = Array.from(conversationRef.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? []).find(node => node.dataset.messageId === id)
      if (target) {
        target.focus({ preventScroll: true })
        setHighlightedMessage(id)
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
          <ChatRow message={item.message} updates={item.updates} highlighted={highlightedMessage} work={item.message.work_id ? workById.get(item.message.work_id) : undefined} messageById={messageById} state={state} name={name} onJumpToMessage={jumpToMessage} onReply={onReply} onRetryMessage={onRetryMessage} />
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

type ChatRowProps = { message: ChatMessage; updates?: ChatMessage[]; highlighted: string | null; work?: Work; messageById: Map<string, ChatMessage>; state: TotState; name: string; onJumpToMessage: (id: string) => void; onReply: (message: ChatMessage, kind?: 'message' | 'group') => void; onRetryMessage?: (id: string) => void }

function deliveryLabel(delivery: NonNullable<ChatMessage['localDelivery']>) {
  if (delivery === 'sending') return 'Sending…'
  if (delivery === 'unconfirmed') return 'Not confirmed'
  return 'Sent'
}

function UserDelivery({ message, onRetry }: { message: ChatMessage; onRetry?: (id: string) => void }) {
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
        <MessageFooter className={cn('flex-wrap gap-2', !message.localDelivery && 'opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100')}>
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
    <MessageFooter className="tot-response-action self-start px-0.5">
      <button type="button" onClick={() => onReply(target, kind)} aria-label={whole ? `Reply to ${name}’s whole response` : `Reply to ${name}’s update`} title={whole ? 'Reply to the whole response' : 'Reply to this update'}
        className="flex min-h-7 items-center gap-1.5 rounded-md px-1.5 text-xs text-foreground/80 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 [@media(hover:none)]:min-h-11">
        <ReplyIcon className="size-3" aria-hidden />Reply
      </button>
    </MessageFooter>
  )
}

function responseChildren(message: ChatMessage, updates?: ChatMessage[]) {
  return (updates ?? [message]).filter((update, index, list) => !list.slice(0, index).some(previous => previous.text === update.text && !previous.artifacts?.length && !update.artifacts?.length && !previous.photos?.length && !update.photos?.length))
}

function AssistantChatRow({ message, updates, highlighted, work, state, name, onJumpToMessage, onReply }: ChatRowProps) {
  const original = replyTarget(state.messages, work?.id)
  const children = responseChildren(message, updates)
  const latest = [...children].reverse().find(child => !child.streaming)
  const segments = responseSegments(children)
  return (
    <Message>
      <MessageContent className="tot-response gap-2">
        {original && <ReferenceChip target={original} label="Jump to your request" onJump={onJumpToMessage} className="max-w-[min(100%,36rem)] self-start text-[0.6875rem]" />}
        {segments.map(segment => segment.kind === 'visual' ? (
          <div key={segment.key} data-message-id={segment.message.id} tabIndex={-1} data-slot="chat-visual" className={cn('w-full min-w-0 outline-none', highlighted === segment.message.id && highlightRing)}>
            {segment.message.artifacts?.map(artifact => <ArtifactFrame key={artifact.id} artifact={artifact} />)}
            {children.length > 1 && !segment.message.streaming && <button type="button" onClick={() => onReply(segment.message)} aria-label="Reply to this visual update" title="Reply to this visual update"
              className="mt-0.5 ml-auto flex min-h-6 items-center gap-1 rounded-md px-1.5 text-[0.6875rem] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 [@media(hover:none)]:min-h-11">
              <ReplyIcon className="size-3" aria-hidden />Reply to update
            </button>}
          </div>
        ) : <Bubble key={segment.key} variant="secondary" className="w-fit max-w-[min(100%,36rem)] self-start gap-1">
          <BubbleContent className="flex w-full flex-col gap-4 overflow-visible rounded-2xl px-4 py-3 text-left">
            {segment.updates.map((update) => (
              <div key={update.id} data-message-id={update.id} tabIndex={-1}
                className={cn('tot-response-update relative min-w-0 outline-none', highlighted === update.id && 'ring-2 ring-primary/45 ring-offset-4 ring-offset-secondary motion-safe:transition-shadow')}>
                <div className="min-w-0">
                  <MessageAttachments message={update} />
                  <Markdown text={update.text} messageId={update.id} streaming={update.streaming} />
                </div>
                {children.length > 1 && !update.streaming && (
                  <div className="mt-0.5 flex justify-end"><button type="button" onClick={() => onReply(update)} aria-label={`Reply to this update: ${excerpt(update).slice(0, 80)}`} title="Reply to this update"
                    className="tot-update-action flex min-h-6 items-center gap-1 rounded-md px-1.5 text-[0.6875rem] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 [@media(hover:none)]:min-h-11">
                    <ReplyIcon className="size-3" aria-hidden />Reply to update
                  </button></div>
                )}
              </div>
            ))}
          </BubbleContent>
        </Bubble>)}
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
      {photo.type === 'file' && <AttachmentTrigger asChild><a href={photo.url} target="_blank" rel="noreferrer" aria-label={`Open ${photo.name}`} /></AttachmentTrigger>}
    </Attachment>)}
  </div>
}
