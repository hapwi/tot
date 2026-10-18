import { CalendarClockIcon, LayoutDashboardIcon, MessageSquareTextIcon, Settings2Icon } from 'lucide-react'

import { isConnected, type Agent, type Project, type TotState, type Work } from '@/lib/api'
import { Companion } from '@/components/companion'
import { SidebarProjects, useProjectActivity } from '@/components/sidebar-projects'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'

type AppSidebarProps = {
  state: TotState
  name: string
  view: 'chat' | 'routines'
  overviewOpen: boolean
  onOverviewToggle: () => void
  activeWork: Work | undefined
  live: boolean
  /** The shared T3 agents snapshot; without it only Tot's own active workers show. */
  agents?: Agent[]
  /** The project whose details are open, if any. */
  selectedProjectId?: string
  onView: (view: 'chat' | 'routines') => void
  onSettings: () => void
  onProject: (project: Project) => void
}

export function AppSidebar({ state, name, view, overviewOpen, onOverviewToggle, agents, selectedProjectId, onView, onSettings, onProject }: AppSidebarProps) {
  const { isMobile, setOpenMobile } = useSidebar()
  const connected = isConnected(state)
  const projects = state.discovery?.projects ?? []
  const activity = useProjectActivity(agents, state.work)
  const runningTotal = [...activity.values()].reduce((sum, a) => sum + a.running + a.waiting, 0)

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
                  isActive={view === 'chat'}
                  aria-current={view === 'chat' ? 'page' : undefined}
                  onClick={choose(() => onView('chat'))}
                  className="max-md:h-10"
                >
                  <MessageSquareTextIcon />
                  <span>Conversation</span>

                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={overviewOpen}
                  aria-expanded={overviewOpen}
                  aria-controls="overview-panel"
                  onClick={choose(onOverviewToggle)}
                  disabled={!connected}
                  className="max-md:h-10"
                >
                  <LayoutDashboardIcon />
                  <span>Overview</span>
                  {runningTotal > 0 && (
                    <span className="ml-auto text-[11px] font-normal text-sidebar-foreground/60 tabular-nums">
                      {runningTotal}
                      <span className="sr-only"> live {runningTotal === 1 ? 'agent' : 'agents'}</span>
                    </span>
                  )}
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={view === 'routines'}
                  aria-current={view === 'routines' ? 'page' : undefined}
                  onClick={choose(() => onView('routines'))}
                  disabled={!connected}
                  className="max-md:h-10"
                >
                  <CalendarClockIcon />
                  <span>Routines</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarHeader>
      <div aria-hidden className="mx-3.5 h-px shrink-0 bg-sidebar-border" />
      <SidebarContent
        aria-label="Projects"
        className="scroll-fade-y scrollbar-thin gap-0 overscroll-contain px-2 pb-3 [--scroll-fade-reveal:12px] [--scroll-fade-size:28px]"
      >
        {projects.length ? (
          <SidebarProjects projects={projects} activity={activity} selectedProjectId={selectedProjectId} onSelect={(project) => choose(() => onProject(project))()} />
        ) : (
          <p className="px-2 py-4 text-[13px] leading-relaxed text-muted-foreground">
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
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  )
}
