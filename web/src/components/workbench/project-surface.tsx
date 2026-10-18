import { useRef, type KeyboardEvent } from 'react'
import { RefreshCwIcon } from 'lucide-react'

import { relativeTime, type Project, type TotState } from '@/lib/api'
import type { ProjectSurface, ProjectView } from '@/lib/workbench'
import type { CapabilityState } from '@/hooks/use-workbench-capabilities'
import { cn } from '@/lib/utils'
import { ProjectFavicon } from '@/components/agent-task'
import { Markdown } from '@/components/markdown'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { ProjectChangesView } from './project-changes'
import { ProjectFilesView } from './project-files'

const views: { id: ProjectView; label: string }[] = [
  { id: 'files', label: 'Files' },
  { id: 'changes', label: 'Changes' },
  { id: 'notes', label: 'Notes' },
]

function Unavailable({ capabilities, onRetry }: { capabilities: Exclude<CapabilityState, { status: 'ready' }>; onRetry: () => void }) {
  if (capabilities.status === 'loading') return <p className="flex items-center gap-2 px-4 py-4 text-[13px] text-muted-foreground"><Spinner className="size-3.5" />Checking what this Tot service can show…</p>
  return (
    <div className="flex flex-col items-start gap-2 px-4 py-4 text-[13px]">
      <p>Files and changes aren’t available from this Tot service.</p>
      <p className="text-muted-foreground">{capabilities.reason}</p>
      <Button variant="outline" size="sm" onClick={onRetry}><RefreshCwIcon data-icon="inline-start" />Check again</Button>
    </div>
  )
}

/** Project-scoped notes: what Tot has recorded and the assignments that touched this project. */
function ProjectNotes({ project, state, name, onOpenWork }: { project: Project; state: TotState; name: string; onOpenWork: (workId: string) => void }) {
  const knowledge = state.knowledge.find(item => item.project_id === project.id)
  const work = state.work.filter(item => item.project_id === project.id)
  return (
    <div className="flex h-full min-h-0 flex-col gap-6 overflow-y-auto px-4 py-4">
      <section className="flex flex-col gap-2">
        <h3 className="text-[13px] font-semibold">What {name} knows</h3>
        {knowledge
          ? <><Markdown text={knowledge.text} className="text-[13px]" /><p className="text-xs text-muted-foreground">Updated {relativeTime(knowledge.updated_at)}</p></>
          : <p className="text-[13px] text-muted-foreground">Nothing recorded for this project yet. {name} saves what it learns while working here.</p>}
      </section>
      <section className="flex flex-col gap-1">
        <h3 className="text-[13px] font-semibold">Assignments</h3>
        {work.length ? (
          <ul className="-mx-2 flex flex-col">
            {work.map(item => (
              <li key={item.id}>
                <button type="button" onClick={() => onOpenWork(item.id)} className="flex w-full items-baseline gap-3 rounded-lg px-2 py-1.5 text-left text-[13px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60">
                  <span className="min-w-0 flex-1 truncate">{item.request}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{item.status.replaceAll('_', ' ')}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="text-[13px] text-muted-foreground">No assignments here yet. Mention {project.title} in the conversation to put {name} on it.</p>}
      </section>
    </div>
  )
}

export function ProjectSurfaceView({ surface, project, state, name, capabilities, onRetryCapabilities, onNavigate, onReference, onOpenWork }: {
  surface: ProjectSurface
  project: Project | undefined
  state: TotState
  name: string
  capabilities: CapabilityState
  onRetryCapabilities: () => void
  onNavigate: (patch: Partial<Pick<ProjectSurface, 'view' | 'path' | 'file'>>) => void
  onReference: (text: string) => void
  onOpenWork: (workId: string) => void
}) {
  const tabs = useRef<HTMLDivElement>(null)
  if (!project) return <p className="px-4 py-4 text-[13px] text-muted-foreground">This project is no longer authorized in T3. Close this tab, or reconnect T3 in Settings.</p>

  // Left/right moves between the three views, as in any tablist.
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    const index = views.findIndex(view => view.id === surface.view)
    const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1 : null
    if (next === null) return
    event.preventDefault()
    const view = views[(next + views.length) % views.length]
    onNavigate({ view: view.id })
    tabs.current?.querySelector<HTMLElement>(`[data-view="${view.id}"]`)?.focus()
  }

  const body = surface.view === 'notes'
    ? <ProjectNotes project={project} state={state} name={name} onOpenWork={onOpenWork} />
    : capabilities.status !== 'ready'
      ? <Unavailable capabilities={capabilities} onRetry={onRetryCapabilities} />
      : surface.view === 'files'
        ? <ProjectFilesView project={project} path={surface.path} file={surface.file} onNavigate={next => onNavigate(next)} onReference={onReference} />
        : <ProjectChangesView project={project} file={surface.file} onSelect={file => onNavigate({ file })} onOpenFile={path => onNavigate({ view: 'files', path: path.split('/').slice(0, -1).join('/'), file: path })} onReference={onReference} />

  return (
    <section aria-label={project.title} className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center gap-3 border-b border-border/70 px-4 py-2.5">
        <ProjectFavicon project={project} className="size-5" />
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate text-sm font-semibold">{project.title}</h2>
          {project.workspaceRoot && <p className="truncate text-xs text-muted-foreground" title={project.workspaceRoot}>{project.workspaceRoot}</p>}
        </div>
        <div ref={tabs} role="tablist" aria-label={`${project.title} views`} onKeyDown={onKey} className="flex shrink-0 rounded-lg bg-muted/70 p-0.5">
          {views.map(view => (
            <button key={view.id} type="button" role="tab" data-view={view.id} aria-selected={surface.view === view.id} tabIndex={surface.view === view.id ? 0 : -1}
              onClick={() => onNavigate({ view: view.id })}
              className={cn('h-7 rounded-md px-2.5 text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 motion-reduce:transition-none', surface.view === view.id && 'bg-background text-foreground shadow-xs')}>
              {view.label}
            </button>
          ))}
        </div>
      </header>
      <div role="tabpanel" aria-label={views.find(view => view.id === surface.view)?.label} className="min-h-0 flex-1">{body}</div>
    </section>
  )
}
