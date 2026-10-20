// Tot's todo-style view of the user's T3 work, in the same attached strip as the agent bar.
import { useState, type ReactNode } from 'react'
import { ChevronDownIcon, CircleAlertIcon, CircleCheckIcon, CircleDashedIcon, CircleDotIcon, CirclePauseIcon, ListChecksIcon, MessageCircleQuestionIcon } from 'lucide-react'

import type { WorkSummaryItem, WorkSummaryState } from '@/lib/api'
import { cn } from '@/lib/utils'
import { usePreferences } from '@/components/preferences'
import { preserveEditorFocus } from '@/lib/confirmed-stop'
import { useStoreSelector } from '@/state/selectors'
import { toggleWorkSummary, useUiState } from '@/state/ui-store'

const NO_ITEMS: WorkSummaryItem[] = []
const finished = (item: WorkSummaryItem) => item.state === 'done' || item.state === 'shipped'

export const useWorkSummary = () => useStoreSelector(state => state.meta?.workSummary?.items ?? NO_ITEMS)

function StateMark({ state }: { state: WorkSummaryState }) {
  const { animate } = usePreferences()
  const icon = 'size-3.5 shrink-0'
  if (state === 'working') return <span aria-hidden className="flex size-3.5 items-center justify-center"><span data-motion={animate ? 'on' : 'off'} className="tot-agent-dot size-1.5 rounded-full bg-primary" /></span>
  if (state === 'needs-input') return <MessageCircleQuestionIcon aria-hidden className={cn(icon, 'text-(--tot-waiting)')} />
  if (state === 'ready-to-test') return <CircleDotIcon aria-hidden className={cn(icon, 'text-(--tot-settled)')} />
  if (state === 'blocked' || state === 'failed') return <CircleAlertIcon aria-hidden className={cn(icon, 'text-destructive')} />
  if (state === 'held') return <CirclePauseIcon aria-hidden className={cn(icon, 'text-muted-foreground/70')} />
  if (state === 'done' || state === 'shipped') return <CircleCheckIcon aria-hidden className={cn(icon, 'text-muted-foreground/70')} />
  return <CircleDashedIcon aria-hidden className={cn(icon, 'text-muted-foreground/70')} />
}

function headline(items: WorkSummaryItem[]) {
  const count = (state: WorkSummaryState) => items.filter(item => item.state === state).length
  const parts = [
    [count('needs-input'), 'needs you', 'need you'],
    [count('working'), 'working', 'working'],
    [count('ready-to-test'), 'to test', 'to test'],
    [count('blocked') + count('failed'), 'blocked', 'blocked'],
  ].filter(([n]) => n).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`)
  const open = items.filter(item => !finished(item)).length
  return parts.length ? parts.join(' · ') : open ? `${open} open` : 'All finished'
}

function Row({ item, onOpen }: { item: WorkSummaryItem; onOpen: (id: string) => void }) {
  const openable = !item.id.startsWith('ordered:')
  const content: ReactNode = (
    <>
      <span className="flex justify-center"><StateMark state={item.state} /></span>
      <span className="flex min-w-0 items-baseline gap-2">
        <span className={cn('truncate text-[0.8125rem]', finished(item) ? 'text-muted-foreground' : 'text-foreground/90')}>{item.title}</span>
        {item.project && <span className="max-w-[8rem] shrink-0 truncate text-muted-foreground max-sm:hidden">{item.project}</span>}
      </span>
      <span className={cn('shrink-0 pr-1 text-right', item.state === 'needs-input' ? 'font-medium text-(--tot-waiting)' : 'text-muted-foreground')}>{item.label}</span>
    </>
  )
  const layout = 'grid min-h-8 w-full min-w-0 grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-x-1 rounded-md py-1 text-left'
  return (
    <li>
      {openable ? (
        <button type="button" onClick={() => onOpen(item.id)} onPointerDown={preserveEditorFocus} title={item.asked ? `You asked: ${item.asked}` : undefined}
          aria-label={`${item.title}${item.project ? `, ${item.project}` : ''}, ${item.label}. Open task`}
          className={cn(layout, 'outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset')}>{content}</button>
      ) : <div className={layout}>{content}</div>}
    </li>
  )
}

/** One line while closed; the user's own toggle opens the task list. Finished work folds away. */
export function WorkSummary({ onOpen }: { onOpen: (workId: string) => void }) {
  const items = useWorkSummary()
  const open = useUiState(state => state.workSummaryOpen)
  const [showFinished, setShowFinished] = useState(false)
  if (!items.length) return null
  const active = items.filter(item => !finished(item)), done = items.filter(finished)
  return (
    <section aria-label="Tasks" data-slot="work-summary" className="pointer-events-auto px-1 text-xs">
      <button type="button" aria-expanded={open} aria-controls="work-summary-rows" onClick={toggleWorkSummary} onPointerDown={preserveEditorFocus}
        aria-label={`Tasks: ${headline(items)}. ${open ? 'Hide' : 'Show'} list`}
        className="flex h-8 w-full items-center gap-2 rounded-md pr-2 pl-2 text-left text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset">
        <ListChecksIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="font-medium text-foreground/80">Tasks</span>
        <span className="truncate tabular-nums">{headline(items)}</span>
        <ChevronDownIcon aria-hidden className={cn('ml-auto size-3.5 shrink-0 transition-transform motion-reduce:transition-none', !open && 'rotate-180')} />
      </button>
      <div id="work-summary-rows" hidden={!open} className="max-h-[clamp(4.5rem,calc(var(--tot-viewport-height,100svh)*0.3),16rem)] overflow-y-auto overscroll-contain">
        {open && (
          <ul className="flex flex-col pb-0.5">
            {active.map(item => <Row key={item.id} item={item} onOpen={onOpen} />)}
            {done.length > 0 && (
              <li>
                <button type="button" aria-expanded={showFinished} onClick={() => setShowFinished(value => !value)} onPointerDown={preserveEditorFocus}
                  className="flex h-7 w-full items-center gap-1 rounded-md pl-2 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset">
                  <ChevronDownIcon aria-hidden className={cn('size-3 transition-transform motion-reduce:transition-none', !showFinished && '-rotate-90')} />
                  {done.length} finished
                </button>
              </li>
            )}
            {showFinished && done.map(item => <Row key={item.id} item={item} onOpen={onOpen} />)}
          </ul>
        )}
      </div>
    </section>
  )
}
