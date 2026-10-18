import { useEffect, useState } from 'react'
import { BotIcon } from 'lucide-react'

import { terminalStatuses, type Agent, type AgentsResponse } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ProviderIcon } from '@/components/provider-icon'

const TICK_MS = 1000
const settledStatuses = new Set([...terminalStatuses, 'idle', 'ready', 'settled'])
const isActive = (agent: Agent) => !settledStatuses.has(agent.status)
const label = (status: string) => status.replaceAll('_', ' ')

// Elapsed time of the actual run, from T3's run start; never inferred from the thread's last update.
function elapsed(startedAt: string | null | undefined, now: number) {
  const start = startedAt ? Date.parse(startedAt) : NaN
  if (!Number.isFinite(start)) return null
  const seconds = Math.max(0, Math.floor((now - start) / 1000))
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(seconds / 3600)}h ${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}m`
}

// Local one-second clock for the run timers, ticking only while the tray is open and the page visible.
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    let timer: ReturnType<typeof setInterval> | undefined
    const start = () => {
      clearInterval(timer)
      if (document.hidden) return
      setNow(Date.now())
      timer = setInterval(() => setNow(Date.now()), TICK_MS)
    }
    start()
    document.addEventListener('visibilitychange', start)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', start)
    }
  }, [active])
  return now
}

function agentSummary(count: number) {
  return count ? `${count} agent${count === 1 ? '' : 's'} running` : 'No agents running'
}

function AgentTrigger({ active, summary, className }: { active: Agent[]; summary: string; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <PopoverTrigger asChild>
          <Button variant="ghost" size={active.length ? 'sm' : 'icon-lg'} className={cn(className, active.length > 0 && 'gap-1.5 px-2')} aria-label={`Agents: ${summary}`}>
            {active.length ? <AgentMarks active={active} /> : <BotIcon className="size-4" />}
            {active.length > 0 && <span className="tabular-nums">{active.length}</span>}
          </Button>
        </PopoverTrigger>
      </TooltipTrigger>
      <TooltipContent>{summary}</TooltipContent>
    </Tooltip>
  )
}

function AgentMarks({ active }: { active: Agent[] }) {
  return <span className="flex -space-x-0.5">
    {active.slice(0, 3).map((agent) => (
      <ProviderIcon key={agent.threadId} driverKind={agent.driverKind} className="size-[18px] rounded-full bg-background ring-2 ring-background" />
    ))}
  </span>
}

function AgentsEmpty({ data }: { data: AgentsResponse | null }) {
  return (
    <Empty className="gap-2 rounded-md p-4 md:p-4">
      <EmptyHeader className="gap-1">
        <EmptyMedia variant="icon" className="mb-1 size-8 [&_svg:not([class*='size-'])]:size-4">
          {data ? <BotIcon /> : <Spinner />}
        </EmptyMedia>
        <EmptyTitle className="text-sm">{data ? 'No agents running' : 'Checking T3…'}</EmptyTitle>
        {data && <EmptyDescription className="text-xs">Agents working in your T3 projects appear here while they run.</EmptyDescription>}
      </EmptyHeader>
    </Empty>
  )
}

function AgentsPanel({ data, error, active, now, onOpen }: { data: AgentsResponse | null; error: string | null; active: Agent[]; now: number; onOpen: (agent: Agent) => void }) {
  const unread = data?.errors.length ?? 0
  return (
    <PopoverContent align="end" collisionPadding={8} className="w-80 max-w-[calc(100vw-1rem)] gap-0 p-1.5">
      <div className="flex items-center justify-between px-2 py-1.5 text-xs text-muted-foreground">
        <span>{active.length ? `Agents · ${active.length} running` : 'Agents'}</span>
      </div>
      <div className="max-h-[min(24rem,calc(var(--radix-popover-content-available-height)-3rem))] overflow-y-auto">
        {error && <p className="px-2 py-1.5 text-sm text-destructive">{error}</p>}
        {!error && !active.length && <AgentsEmpty data={data} />}
        <ul className="flex flex-col">
          {active.map((agent) => <AgentRow key={agent.threadId} agent={agent} now={now} onOpen={() => onOpen(agent)} />)}
        </ul>
        {unread > 0 && (
          <p className="border-t px-2 py-1.5 text-xs text-muted-foreground" title={data?.errors.map((item) => item.message).join('\n')}>
            {unread} project{unread === 1 ? '' : 's'} could not be read.
          </p>
        )}
      </div>
    </PopoverContent>
  )
}

/** Header tray of agents T3 reports as running, in the spirit of T3's Lineage list. Polls only while open and visible. */
export function AgentsMenu({ snapshot, onOpenAgent, className }: { snapshot: { data: AgentsResponse | null; error: string | null; load: () => Promise<void> }; onOpenAgent: (agent: Agent) => void; className?: string }) {
  const [open, setOpen] = useState(false)
  const { data, error } = snapshot
  const active = (data?.agents ?? []).filter(isActive)
  const now = useNow(open)
  const summary = agentSummary(active.length)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <AgentTrigger active={active} summary={summary} className={className} />
      <AgentsPanel data={data} error={error} active={active} now={now} onOpen={(agent) => { setOpen(false); onOpenAgent(agent) }} />
    </Popover>
  )
}

function AgentRow({ agent, now, onOpen }: { agent: Agent; now: number; onOpen: () => void }) {
  const started = elapsed(agent.startedAt, now)
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="grid w-full grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
        aria-label={`View ${agent.title}, ${label(agent.status)}${started ? `, running ${started}` : ''}`}
      >
        <span className="relative flex size-4">
          <ProviderIcon driverKind={agent.driverKind} />
          <span className={cn('absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-2 ring-popover', agent.status === 'running' ? 'bg-primary' : 'bg-amber-500')} aria-hidden />
        </span>
        <span className="truncate">{agent.title}</span>
        <span className="min-w-8 text-right text-xs text-muted-foreground tabular-nums" title={started ? `Run started ${new Date(agent.startedAt!).toLocaleTimeString()}` : label(agent.status)}>
          {started ?? '–'}
        </span>
      </button>
    </li>
  )
}
