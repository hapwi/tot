// Inset, attached utility surface adapted from T3 Code ComposerBanner/ComposerTasksBadge
// (MIT, see vendor/t3/LICENSE): one-line header with count and chevron above the composer.
import { useRef, useState } from 'react'
import { ChevronDownIcon, LayersIcon, PlayIcon, SquareIcon, TelescopeIcon } from 'lucide-react'

import { post, type Agent, type Project } from '@/lib/api'
import { cn } from '@/lib/utils'
import { orderAgents } from '../../../src/agent-order'
import { AgentElapsed, ProjectFavicon } from '@/components/agent-task'
import { ProviderIcon } from '@/components/provider-icon'
import { providerLabel } from '@/lib/provider-label'
import { isScratch } from '@/lib/scratch-project'
import { Spinner } from '@/components/ui/spinner'
import { confirmedStop, preserveEditorFocus } from '@/lib/confirmed-stop'

const DEFAULT_ROWS = 3
const runKey = (agent: Agent) => `${agent.threadId}:${agent.runId ?? ''}`

/** The start T3 reported for each exact run is kept when a later partial read omits it. */
function useStableStarts(agents: Agent[]) {
  const starts = useRef(new Map<string, string>())
  const live = new Set(agents.map(runKey))
  for (const key of starts.current.keys()) if (!live.has(key)) starts.current.delete(key)
  return orderAgents(agents.map(agent => {
    const key = runKey(agent)
    const known = starts.current.get(key)
    if (agent.startedAt && !known) starts.current.set(key, agent.startedAt)
    return known && known !== agent.startedAt ? { ...agent, startedAt: known } : agent
  }))
}

export function RunningAgents({ agents: unordered, projects, error, onOpen, onChanged }: { agents: Agent[]; projects: Project[]; error?: string | null; onOpen: (agent: Agent) => void; onChanged: () => Promise<unknown> }) {
  const agents = useStableStarts(unordered)
  const [pending, setPending] = useState(new Set<string>())
  const pendingRef = useRef(new Set<string>())
  const [actionError, setActionError] = useState('')
  const [collapsed, setCollapsed] = useState(false)
  const [showAll, setShowAll] = useState(false)
  if (!agents.length) return null

  const hidden = agents.length - DEFAULT_ROWS
  const visible = showAll ? agents : agents.slice(0, DEFAULT_ROWS)
  const count = `${agents.length} ${agents.length === 1 ? 'agent' : 'agents'}`
  // Each actual provider once, in the dock's oldest-first order.
  const providers = [...new Set(agents.map(agent => agent.driverKind ?? 'unknown'))]

  async function act(agent: Agent) {
    const key = runKey(agent)
    if (!agent.runId || pendingRef.current.has(key)) return
    pendingRef.current.add(key)
    setPending(new Set(pendingRef.current))
    setActionError('')
    try {
      if (agent.resumable) await post('/api/agent/resume', { threadId: agent.threadId, runId: agent.runId })
      else await confirmedStop('/api/agent/stop', { threadId: agent.threadId, runId: agent.runId })
      await onChanged()
    }
    catch (e) { setActionError(e instanceof Error ? e.message : 'The run could not be updated.') }
    finally { pendingRef.current.delete(key); setPending(new Set(pendingRef.current)) }
  }

  return (
    <section aria-label="Running agents" data-slot="agents-dock" className="pointer-events-auto mx-5 rounded-t-xl border border-b-0 border-border/80 bg-(--tot-composer-surface) px-1 pt-1 pb-1 text-xs sm:mx-7">
      <button type="button" aria-expanded={!collapsed} aria-controls="agents-dock-rows" aria-label={`${count} running${providers.length ? `: ${providers.map(driver => providerLabel(driver === 'unknown' ? null : driver)).join(', ')}` : ''}`} onClick={() => setCollapsed(value => !value)}
        onPointerDown={event => {
          // Keep editor blur from moving this target before the pointer is released.
          if (event.button === 0 && document.activeElement?.id === 'composer') event.preventDefault()
        }}
        className="flex h-7 w-full items-center gap-1.5 rounded-md pr-0.5 pl-2 text-left text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset">
        <span className="flex items-center gap-1.5" aria-hidden>
          {providers.map(driver => <ProviderIcon key={driver} driverKind={driver === 'unknown' ? null : driver} className="size-3.5" />)}
        </span>
        {collapsed && <span className="font-medium tabular-nums" aria-hidden>{agents.length}</span>}
        <ChevronDownIcon aria-hidden className={cn('ml-auto size-3.5 transition-transform motion-reduce:transition-none', collapsed && 'rotate-180')} />
      </button>
      {!collapsed && (
        <div id="agents-dock-rows" className="max-h-[min(15rem,calc(var(--tot-viewport-height,100dvh)*0.26))] overflow-y-auto overscroll-contain">
          <ul className="flex flex-col">
            {visible.map(agent => <DockRow key={runKey(agent)} agent={agent} projects={projects} busy={pending.has(runKey(agent))} onOpen={onOpen} onAct={act} />)}
          </ul>
          {hidden > 0 && (
            <button type="button" aria-expanded={showAll} onClick={() => setShowAll(value => !value)}
              className="ml-7 h-6 rounded px-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60">
              {showAll ? 'Show less' : `Show ${hidden} more`}
            </button>
          )}
        </div>
      )}
      {(actionError || error) && <p role="alert" className="truncate px-2 pb-0.5 text-destructive" title={actionError || error || undefined}>{actionError || error}</p>}
    </section>
  )
}

function dockScope(agent: Agent, projects: Project[]) {
  const project = projects.find(project => project.id === agent.projectId)
  // T3's scratch "project" is not a repository: lead with the task and label it Workspace.
  const general = !agent.projectId || (project ? isScratch(project) : false)
  const scope = general ? 'Workspace' : project?.title ?? agent.projectTitle ?? 'Project'
  return { project, general, research: agent.role === 'research', scope }
}

function dockScopeIcon(general: boolean, research: boolean, project: Project | undefined) {
  if (!general) return <ProjectFavicon project={project} className="size-4" />
  if (research) return <TelescopeIcon className="size-4 text-muted-foreground" />
  return <LayersIcon className="size-4 text-muted-foreground" />
}

function dockActionIcon(busy: boolean, resumable?: boolean) {
  if (busy) return <Spinner className="size-3" />
  if (resumable) return <PlayIcon className="size-3" />
  return <SquareIcon className="size-2.5 fill-current" />
}

function dockActionLabel(busy: boolean, resumable: boolean | undefined, title: string) {
  const verb = busy ? (resumable ? 'Continuing' : 'Stopping') : resumable ? 'Continue' : 'Stop'
  return `${verb} ${title}`
}

function dockActionTitle(resumable: boolean | undefined, title: string) {
  return resumable ? 'Continue this interrupted run in the same thread' : `Stop ${title}`
}

function DockRow({ agent, projects, busy, onOpen, onAct }: { agent: Agent; projects: Project[]; busy: boolean; onOpen: (agent: Agent) => void; onAct: (agent: Agent) => void }) {
  const { project, general, research, scope } = dockScope(agent, projects)
  return (
    <li className="group/row grid min-h-8 grid-cols-[minmax(0,1fr)_1.75rem] [@media(pointer:coarse)]:grid-cols-[minmax(0,1fr)_2.75rem] items-center rounded-md hover:bg-accent/50">
      <button type="button" onClick={() => onOpen(agent)} aria-label={`Open ${agent.title}, ${scope}`}
        className="grid min-w-0 grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-x-1 rounded-md py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset">
        <span className="flex justify-center" aria-hidden>
          {dockScopeIcon(general, research, project)}
        </span>
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[0.8125rem] text-foreground/90">{agent.title}</span>
          <span className="max-w-[9rem] shrink-0 truncate text-muted-foreground max-sm:hidden">{scope}</span>
        </span>
        <span className="flex items-center gap-2 pr-1 pl-1">
          <ProviderIcon driverKind={agent.driverKind} label={providerLabel(agent.driverKind)} className="size-3.5" />
          <span className="min-w-[3.25rem] text-right"><AgentElapsed status={agent.status} startedAt={agent.startedAt} /></span>
        </span>
      </button>
      <button type="button" disabled={!agent.runId || busy} onClick={() => onAct(agent)}
        onPointerDown={preserveEditorFocus}
        aria-label={dockActionLabel(busy, agent.resumable, agent.title)} aria-busy={busy} title={dockActionTitle(agent.resumable, agent.title)}
        className="flex size-7 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50">
        {dockActionIcon(busy, agent.resumable)}
      </button>
    </li>
  )
}
