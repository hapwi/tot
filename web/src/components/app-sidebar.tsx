import { memo } from 'react'
import { CalendarClockIcon, GlobeIcon, MessageSquareTextIcon, Settings2Icon } from 'lucide-react'
import { probe } from '@/lib/profile-probe'

import { terminalStatuses, type Work } from '@/lib/api'
import { useStoreSelector, useConnected, useDiscoveryProjects, useAssignments } from '@/state/selectors'
import { activeSurface, surfaces, type Surface, type WorkbenchState } from '@/lib/workbench'
import { cn } from '@/lib/utils'
import { Companion } from '@/components/companion'
import { SidebarProjects, useProjectActivity } from '@/components/sidebar-projects'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'

type AppSidebarProps = {
  name: string
  bench: WorkbenchState
  /** False while a work-area surface covers the conversation. */
  conversationShown: boolean
  onConversation: () => void
  onOpen: (surface: Surface) => void
  onToggle: (surface: Surface) => void
  /** Shows the latest browser tab, or a new-tab page when none is open. */
  onBrowser: () => void
  onSettings: () => void
}

const RECENT_SETTLED = 3

/** Unfinished assignments first, then the few most recently settled; the conversation holds the rest. */
function sidebarAssignments(work: Work[]) {
  const open = work.filter(item => !terminalStatuses.has(item.status))
  const settled = work.filter(item => terminalStatuses.has(item.status)).sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, RECENT_SETTLED)
  return [...open, ...settled]
}

function assignmentTone(work: Work) {
  if (work.error && !work.result) return 'failed'
  if (work.execution?.phase === 'waiting' || work.status === 'waiting') return 'waiting'
  if (!terminalStatuses.has(work.status)) return 'live'
  return ['failed', 'interrupted', 'cancelled', 'rolled_back', 'blocked'].includes(work.status) ? 'failed' : 'done'
}

export const AppSidebar = memo(function AppSidebar({ name, bench, conversationShown, onConversation, onOpen, onToggle, onBrowser, onSettings }: AppSidebarProps) {
  probe('AppSidebar', 'sidebar')
  const { isMobile, setOpenMobile } = useSidebar()
  const connected = useConnected()
  const projects = useDiscoveryProjects()
  const work = useAssignments()
  const runningAgents = useStoreSelector(state => state.agents?.agents)
  const serviceVersion = useStoreSelector(state => state.meta?.service?.version)
  const activity = useProjectActivity(runningAgents, work)
  const current = bench.open ? activeSurface(bench) : null
  const selectedProjectId = current?.kind === 'project' ? current.projectId : undefined
  const harnessPending = useStoreSelector(state => state.meta?.harnessPending === true)
  const assignments = sidebarAssignments(work)

  // The drawer gets out of the way once a choice is made; the desktop sidebar stays put.
  const choose = (action: () => void) => () => {
    action()
    if (isMobile) setOpenMobile(false)
  }
  return (
    <Sidebar variant="inset">
      <SidebarHeader className="gap-3 p-2 pt-[max(0.75rem,env(safe-area-inset-top))] md:pt-3">
        <div className="flex items-center gap-2.5 pl-1.5 max-md:min-h-14 max-md:pl-14">
          <Companion className="size-8 shrink-0" motion={false} />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm leading-tight font-semibold tracking-tight">{name}</span>
            <span className="truncate text-xs leading-tight text-sidebar-foreground/60">Head developer</span>
          </div>

        </div>
        <SidebarGroup className="p-0">
          <SidebarGroupContent>
            <SidebarMenu className="gap-px">
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={conversationShown && !current}
                  onClick={choose(onConversation)}
                  className="max-md:h-10"
                >
                  <MessageSquareTextIcon />
                  <span>Conversation</span>

                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={current?.kind === 'routines'}
                  aria-pressed={current?.kind === 'routines'}
                  onClick={choose(() => onToggle(surfaces.routines()))}
                  disabled={!connected}
                  className="max-md:h-10"
                >
                  <CalendarClockIcon />
                  <span>Routines</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={current?.kind === 'browser'}
                  aria-pressed={current?.kind === 'browser'}
                  onClick={choose(onBrowser)}
                  className="max-md:h-10"
                >
                  <GlobeIcon />
                  <span>Browser</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarHeader>
      <div aria-hidden className="mx-3.5 h-px shrink-0 bg-sidebar-border" />
      <SidebarContent
        aria-label="Projects"
        aria-busy={harnessPending}
        className="scroll-fade-y gap-0 overscroll-contain px-2 pb-3 [--scroll-fade-reveal:12px] [--scroll-fade-size:28px]"
      >
        {harnessPending && <p role="status" className="px-2 py-3 text-xs text-muted-foreground">Loading projects and assignments…</p>}
        {assignments.length > 0 && (
          <SidebarGroup className="p-0 pt-3">
            <SidebarGroupLabel className="h-7 px-2 text-xs font-medium text-sidebar-foreground/60">Assignments</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu className="gap-px">
                {assignments.map(work => {
                  const tone = assignmentTone(work)
                  const selected = current?.kind === 'work' && current.workId === work.id
                  return (
                    <SidebarMenuItem key={work.id}>
                      <SidebarMenuButton isActive={selected} aria-current={selected ? 'true' : undefined} onClick={choose(() => onOpen(surfaces.work(work.id)))}
                        aria-label={`${work.goal?.title ?? work.request.split('\n')[0]}, ${work.status.replaceAll('_', ' ')}`} title={work.request} className="max-md:h-10 [&>span]:min-w-0">
                        <span aria-hidden className="flex size-4 shrink-0 items-center justify-center"><span className={cn('tot-assignment-mark size-2 rounded-full', `tot-assignment-mark-${tone}`)} /></span>
                        <span className={cn('truncate', tone === 'done' && 'text-sidebar-foreground/65')}>{work.goal?.title ?? work.request.split('\n')[0]}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  )
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
        {projects.length ? (
          <SidebarProjects projects={projects} activity={activity} selectedProjectId={selectedProjectId} onSelect={(project) => choose(() => onOpen(surfaces.project(project.id)))()} />
        ) : (
          <p className="px-2 py-4 text-ui leading-relaxed text-muted-foreground">
            {connected ? 'No projects authorized yet. Projects you allow in T3 appear here.' : 'Connect T3 to see your projects.'}
          </p>
        )}
      </SidebarContent>
      <SidebarFooter className="p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:pb-2">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton onClick={choose(onSettings)} className="h-auto gap-2.5 py-2">
              <Settings2Icon />
              <span>Settings</span>
              {serviceVersion && <span className="ml-auto font-mono text-ui-2xs text-sidebar-foreground/55 tabular-nums" title={`Running Tot ${serviceVersion}`}><span className="sr-only">, running Tot </span>v{serviceVersion}</span>}
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  )
})
