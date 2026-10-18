import { machineStorageKey } from '@/lib/machines'
import { useCallback, useEffect, useReducer, useRef, useState, type CSSProperties, type Dispatch, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { CalendarClockIcon, FlagIcon, GlobeIcon, LayoutGridIcon, PanelRightOpenIcon, RefreshCwIcon, XIcon } from 'lucide-react'

import { getJson, isConnected, terminalStatuses, type Agent, type AgentsResponse, type ChatMessage, type Overview as OverviewData } from '@/lib/api'
import { activeSurface, loadWorkbench, saveWorkbench, surfaces, workbenchReducer, type Surface, type WorkbenchAction, type WorkbenchState } from '@/lib/workbench'
import { useTotState } from '@/hooks/use-tot-state'
import { useAgents } from '@/hooks/use-agents'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useVisualViewport } from '@/hooks/use-visual-viewport'
import { useWorkbenchCapabilities } from '@/hooks/use-workbench-capabilities'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentThreadView } from '@/components/agent-thread'
import { ProjectFavicon } from '@/components/agent-task'
import { RunningAgents } from '@/components/running-agents'
import { Companion } from '@/components/companion'
import { AppSidebar } from '@/components/app-sidebar'
import { Composer, type ReplyTarget } from '@/components/composer'
import { Conversation } from '@/components/conversation'
import { excerpt } from '@/lib/excerpt'
import { PendingInputPanel } from '@/components/pending-input'
import { Overview } from '@/components/overview'
import { ProviderIcon } from '@/components/provider-icon'
import { Routines } from '@/components/routines'
import { PreferencesProvider, usePreferences } from '@/components/preferences'
import { SettingsDialog, type SettingsTab } from '@/components/settings-dialog'
import { Welcome } from '@/components/welcome'
import { NativePreview } from '@/components/workbench/native-preview'
import { ProjectSurfaceView } from '@/components/workbench/project-surface'
import { WorkAssignment } from '@/components/workbench/work-assignment'
import { WorkbenchPanel, type SurfaceLabel } from '@/components/workbench/workbench-panel'
import { setupStage } from '@/lib/setup-stage'
import { WorkNotice } from '@/components/work-status'
import { cn } from '@/lib/utils'

import { hasLiveExecution, isExecuting, isAgentExecuting } from '../../src/work-execution'

const IDLE_MS = 15 * 60 * 1000
// Every floating header control shares one size and icon size on both sides.
const FLOATING_CONTROL = 'pointer-events-auto h-9 min-w-9 rounded-xl border border-border/50 bg-card/90 shadow-sm backdrop-blur-md [&_svg]:size-[18px]!'

type ShellState = NonNullable<ReturnType<typeof useTotState>['state']>

function shellFrame(state: ShellState, nickname: string) {
  const name = nickname.trim() || 'Tot'
  const stage = setupStage(state)
  const activeWork = state.work.find(hasLiveExecution)
  const latestWork = activeWork ?? state.work.find((work) => !terminalStatuses.has(work.status) || (work.error && !work.result))
  const blocked = stage === 'connect' ? 'Connect T3 to start…' : stage === 'discover' ? 'Waiting for T3 discovery…' : stage === 'model' ? 'Choose a lead model to start…' : null
  const showWelcome = stage !== 'ready' || state.messages.length === 0
  return { name, stage, activeWork, latestWork, blocked, showWelcome }
}

function companionWorking(activeWork: ShellState['work'][number] | undefined, agentCount: number) {
  return Boolean(activeWork && isExecuting(activeWork)) || agentCount > 0
}

function listedAgents(data: AgentsResponse | null | undefined) {
  return [...data?.agents ?? [], ...data?.paused ?? []]
}

function discoveredProjects(state: ShellState) {
  return state.discovery?.projects ?? []
}

export function App() {
  const { state, error, live, refresh, sendMessage, retryMessage } = useTotState()

  if (!state) {
    return (
      <div className="flex h-dvh items-center justify-center p-6">
        {error ? (
          <Alert variant="destructive" className="max-w-sm">
            <AlertDescription>{error} Make sure the Tot service is running, then reload.</AlertDescription>
          </Alert>
        ) : (
          <div className="flex w-full max-w-md flex-col items-center gap-4" aria-label="Loading Tot">
            <Skeleton className="size-24 rounded-full" />
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-4 w-64" />
          </div>
        )}
      </div>
    )
  }

  return (
    <PreferencesProvider saved={state.preferences}>
      <TooltipProvider delayDuration={400}>
        <Shell state={state} live={live} refresh={refresh} sendMessage={sendMessage} retryMessage={retryMessage} />
      </TooltipProvider>
    </PreferencesProvider>
  )
}

/** Inserts text at the composer caret through the native setter, so the draft saves as if typed. */
function insertIntoComposer(input: HTMLTextAreaElement | null, text: string, replace = false) {
  if (!input) return
  const start = replace ? 0 : input.selectionStart, end = replace ? input.value.length : input.selectionEnd
  const before = input.value.slice(0, start)
  const spaced = !replace && before && !/\s$/.test(before) ? ` ${text}` : text
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(input, before + spaced + input.value.slice(end))
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.focus()
  const caret = start + spaced.length
  input.setSelectionRange(caret, caret)
}

function Shell({ state, live, refresh, sendMessage, retryMessage }: { state: ShellState; live: boolean; refresh: () => Promise<void>; sendMessage: ReturnType<typeof useTotState>['sendMessage']; retryMessage: ReturnType<typeof useTotState>['retryMessage'] }) {
  useVisualViewport()
  const { prefs } = usePreferences()
  const narrow = useMediaQuery('(max-width: 1023px)')
  const WORKBENCH_KEY = machineStorageKey('tot:workbench:v1')
  const [bench, dispatch] = useReducer(workbenchReducer, WORKBENCH_KEY, loadWorkbench)
  useEffect(() => saveWorkbench(WORKBENCH_KEY, bench), [WORKBENCH_KEY, bench])
  const overlay = bench.open && (narrow || bench.maximized)
  const current = bench.open ? activeSurface(bench) : null

  const [overview, setOverview] = useState<OverviewData | null>(null)
  const [overviewLoading, setOverviewLoading] = useState(false)
  const [overviewError, setOverviewError] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('tot')
  const composerOverlay = useRef<HTMLDivElement>(null)
  const [composerInset, setComposerInset] = useState(0)
  // T3 ChatView measures the overlay; the timeline and a covering work area reserve only its actual
  // footprint. Committing synchronously keeps both in the same frame as the composer's new geometry.
  useEffect(() => {
    const node = composerOverlay.current
    if (!node) return
    const measure = () => setComposerInset(Math.ceil(node.getBoundingClientRect().height))
    const observer = new ResizeObserver(() => flushSync(measure))
    observer.observe(node); measure()
    return () => observer.disconnect()
  }, [])
  const [notice, setNotice] = useState<string | null>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const attachRef = useRef<((files: File[]) => void) | null>(null)
  // A reply target persists like the draft, independently of its text and files.
  const REPLY_KEY = machineStorageKey('tot:replyTo')
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(() => { try { return JSON.parse(localStorage.getItem(REPLY_KEY) ?? 'null') } catch { return null } })
  const reply = (message: ChatMessage, kind: 'message' | 'group' = 'message') => {
    const next: ReplyTarget = { id: message.id, text: excerpt(kind === 'group' ? state.messages.find(item => item.id === message.work_id) ?? message : message).slice(0, 240), kind, workId: message.work_id ?? undefined }
    setReplyTo(next)
    localStorage.setItem(REPLY_KEY, JSON.stringify(next))
    // On a phone the work area covers the chat; replying returns to it.
    if (overlay) dispatch({ type: 'hide' })
    composerRef.current?.focus()
  }
  const clearReply = useCallback(() => { setReplyTo(null); localStorage.removeItem(REPLY_KEY) }, [])
  const scrollToEndRef = useRef<((animated?: boolean) => void) | null>(null)

  const connected = isConnected(state)
  const agentSnapshot = useAgents(connected, state.work.map(work => `${work.id}:${work.status}`).join('|'))
  const { capabilities, refresh: refreshCapabilities } = useWorkbenchCapabilities(connected ? `${state.connection?.endpoint}:${state.connection?.environmentId ?? ''}` : null)
  const { name, stage, activeWork, latestWork, blocked, showWelcome } = shellFrame(state, prefs.nickname)

  const showNotice = useCallback((message: string) => setNotice(message), [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 12000)
    return () => clearTimeout(timer)
  }, [notice])

  // OAuth returns with ?connectionError=… on failure; show it once, then clean the URL.
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    if (params.has('connectionError')) setNotice(params.get('connectionError'))
    if (location.search) history.replaceState(null, '', '/')
  }, [])

  const loadOverview = useCallback(async (force = false) => {
    setOverviewLoading(true)
    setOverviewError(null)
    try {
      setOverview(await getJson<OverviewData>(`/api/overview${force ? '?refresh=1' : ''}`))
    } catch (e) {
      setOverviewError(e instanceof Error ? e.message : 'The overview could not be read from T3.')
    } finally {
      setOverviewLoading(false)
    }
  }, [])
  const overviewShown = current?.kind === 'overview'
  useEffect(() => { if (overviewShown) void loadOverview() }, [overviewShown, loadOverview])

  const open = useCallback((surface: Surface, auto = false) => dispatch({ type: 'open', surface, auto }), [])
  const returnToComposer = useCallback(() => composerRef.current?.focus({ preventScroll: true }), [])

  // Overview appears after 15 minutes without typing, clicking, scrolling or touching, unless the
  // user is already looking at something in the work area or a dialog.
  const idleBlocked = settingsOpen || bench.open || !connected
  const idleBlockedRef = useRef(idleBlocked)
  useEffect(() => { idleBlockedRef.current = idleBlocked }, [idleBlocked])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!idleBlockedRef.current && !document.querySelector('[role="dialog"]')) open(surfaces.overview(), true)
      }, IDLE_MS)
    }
    const events = ['pointerdown', 'keydown', 'input', 'wheel', 'touchstart'] as const
    for (const event of events) document.addEventListener(event, arm, { passive: true, capture: true })
    arm()
    return () => {
      clearTimeout(timer)
      for (const event of events) document.removeEventListener(event, arm, { capture: true })
    }
  }, [open])

  // Mod+J shows or hides the work area, wherever focus is.
  const benchRef = useRef(bench)
  useEffect(() => { benchRef.current = bench }, [bench])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'j' || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey)) return
      event.preventDefault()
      const now = benchRef.current
      if (now.open) { dispatch({ type: 'hide' }); composerRef.current?.focus({ preventScroll: true }) }
      else if (now.activeId) dispatch({ type: 'show' })
      else open(surfaces.overview())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  function openSettings(tab: SettingsTab = 'tot') {
    setSettingsTab(tab)
    setSettingsOpen(true)
  }

  function suggest(text: string) {
    insertIntoComposer(composerRef.current, text, true)
  }

  const agents = listedAgents(agentSnapshot.data)
  const agentCount = agentSnapshot.data?.agents.filter(isAgentExecuting).length ?? 0
  const projects = discoveredProjects(state)
  const openWork = (workId: string) => open(surfaces.work(workId))

  const describe = (surface: Surface): SurfaceLabel => {
    switch (surface.kind) {
      case 'overview': return { label: 'Overview', icon: <LayoutGridIcon /> }
      case 'routines': return { label: 'Routines', icon: <CalendarClockIcon /> }
      case 'preview': return { label: 'Preview', icon: <GlobeIcon /> }
      case 'work': {
        const work = state.work.find(item => item.id === surface.workId)
        return { label: work ? work.request.split('\n')[0] : 'Assignment', icon: <FlagIcon />, live: Boolean(work && hasLiveExecution(work)) }
      }
      case 'agent': {
        const agent = agents.find(item => item.threadId === surface.agent.threadId) ?? surface.agent
        return { label: agent.title, icon: <ProviderIcon driverKind={agent.driverKind} className="size-3.5" />, live: isAgentExecuting(agent) }
      }
      case 'project': {
        const project = projects.find(item => item.id === surface.projectId)
        return { label: project?.title ?? 'Project', icon: <ProjectFavicon project={project} className="size-3.5" /> }
      }
    }
  }

  const surfaceBody = (surface: Surface) => {
    switch (surface.kind) {
      case 'overview': return <OverviewSurface data={overview} loading={overviewLoading} error={overviewError} auto={bench.auto} onRefresh={() => void loadOverview(true)} />
      case 'routines': return <div className="flex h-full min-h-0"><Routines embedded projects={projects} onClose={() => dispatch({ type: 'close', id: surface.id })} /></div>
      case 'preview': return <NativePreview active projects={projects} defaultProjectId={projectScope(bench)} onCapture={file => attachRef.current?.([file])} />
      case 'work': {
        const work = state.work.find(item => item.id === surface.workId)
        if (!work) return <p className="px-4 py-4 text-[13px] text-muted-foreground">This assignment is no longer in {name}’s records.</p>
        return <WorkAssignment work={work} state={state} agents={agents} name={name} onError={showNotice}
          onOpenAgent={agent => open(surfaces.agent(agent))} onOpenProject={projectId => open(surfaces.project(projectId, 'changes'))} />
      }
      case 'agent':
        return <div className="flex h-full min-h-0 flex-col"><AgentThreadView embedded key={`${state.connection?.environmentId ?? state.connection?.endpoint}:${surface.agent.threadId}`} environmentKey={`${state.connection?.endpoint}:${state.connection?.environmentId ?? ''}`} agent={surface.agent} onBack={() => dispatch({ type: 'close', id: surface.id })} /></div>
      case 'project':
        return <ProjectSurfaceView surface={surface} project={projects.find(item => item.id === surface.projectId)} state={state} name={name}
          capabilities={capabilities} onRetryCapabilities={refreshCapabilities}
          onNavigate={patch => dispatch({ type: 'navigate', id: surface.id, patch })}
          onReference={text => { if (overlay) dispatch({ type: 'hide' }); insertIntoComposer(composerRef.current, text) }}
          onOpenWork={openWork} />
    }
  }

  return (
    <SidebarProvider defaultOpen={false} className="tot-viewport min-h-0" style={{ '--sidebar-width': '15rem' } as CSSProperties}>
      <AppSidebar
        state={state}
        name={name}
        bench={bench}
        conversationShown={!overlay}
        agents={agentSnapshot.data?.agents}
        live={live}
        onConversation={() => { if (overlay) dispatch({ type: 'hide' }); returnToComposer() }}
        onOpen={surface => open(surface)}
        onToggle={surface => current?.id === surface.id ? dispatch({ type: 'hide' }) : open(surface)}
        onSettings={() => openSettings()}
      />
      <SidebarInset className="relative min-h-0 min-w-0 flex-row overflow-hidden">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <ShellHeader name={name} showWelcome={showWelcome} activeWork={activeWork} agentCount={agentCount} connected={connected} bench={bench} dispatch={dispatch} onOverview={() => open(surfaces.overview())} />
          <ShellStage covered={overlay} showWelcome={showWelcome} state={state} name={name} scrollToEndRef={scrollToEndRef} reply={reply} retryMessage={retryMessage} showNotice={showNotice} composerInset={composerInset} refresh={refresh} suggest={suggest} onOpenWork={openWork} />
          <ShellComposerDock composerOverlay={composerOverlay} state={state} notice={notice} onDismissNotice={() => setNotice(null)} latestWork={latestWork} stage={stage} name={name} showNotice={showNotice} refresh={refresh} agentSnapshot={agentSnapshot} onOpenAgent={agent => open(surfaces.agent(agent))} onOpenWork={openWork} composerRef={composerRef} attachRef={attachRef} activeWork={activeWork} blocked={blocked} sendMessage={sendMessage} onSubmitted={() => scrollToEndRef.current?.()} replyTo={replyTo} onClearReply={clearReply} />
          {overlay && current && (
            <WorkbenchPanel state={bench} dispatch={dispatch} overlay narrow={narrow} composerInset={composerInset} describe={describe} onReturnToComposer={returnToComposer}>
              {surfaceBody(current)}
            </WorkbenchPanel>
          )}
        </div>
        {!overlay && current && (
          <WorkbenchPanel state={bench} dispatch={dispatch} overlay={false} narrow={narrow} composerInset={composerInset} describe={describe} onReturnToComposer={returnToComposer}>
            {surfaceBody(current)}
          </WorkbenchPanel>
        )}
      </SidebarInset>

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        tab={settingsTab}
        onTabChange={setSettingsTab}
        state={state}
        activeWork={Boolean(activeWork)}
        onError={showNotice}
        refresh={refresh}
      />
    </SidebarProvider>
  )
}

/** Newly opened previews belong to the project whose tab was used most recently, if any. */
function projectScope(bench: WorkbenchState) {
  const project = [...bench.surfaces].reverse().find(surface => surface.kind === 'project')
  return project?.kind === 'project' ? project.projectId : null
}

function OverviewSurface({ data, loading, error, auto, onRefresh }: { data: OverviewData | null; loading: boolean; error: string | null; auto: boolean; onRefresh: () => void }) {
  return (
    <section aria-labelledby="overview-title" className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border/70 px-4 py-2.5">
        <h2 id="overview-title" className="mr-auto text-sm font-semibold">Overview</h2>
        <Button variant="ghost" size="sm" onClick={onRefresh} disabled={loading}>
          {loading ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
          Refresh
        </Button>
      </div>
      <Overview data={data} loading={loading} error={error} auto={auto} />
    </section>
  )
}

function ShellHeader({ name, showWelcome, activeWork, agentCount, connected, bench, dispatch, onOverview }: {
  name: string
  showWelcome: boolean
  activeWork: ShellState['work'][number] | undefined
  agentCount: number
  connected: boolean
  bench: WorkbenchState
  dispatch: Dispatch<WorkbenchAction>
  onOverview: () => void
}) {
  const hasTabs = bench.surfaces.length > 0
  return (
    <header className="pointer-events-none absolute inset-x-0 top-[var(--tot-safe-top)] z-10 flex items-start gap-2 px-3 pt-3">
      <SidebarTrigger className={cn(FLOATING_CONTROL, 'size-9')} />
      <h1 className="sr-only">Conversation with {name}</h1>
      {/* Floats above the chat with a localized, faded backdrop; hidden on welcome, which shows the companion large. */}
      <div aria-hidden className={cn('pointer-events-none absolute top-2.5 left-1/2 isolate flex -translate-x-1/2 flex-col items-center', showWelcome && 'invisible')}>
        <span className="absolute -inset-x-8 -inset-y-4 -z-10 rounded-full bg-background/30 backdrop-blur-md [mask-image:radial-gradient(ellipse,black_35%,transparent_72%)]" />
        <Companion className="size-16" mood={companionWorking(activeWork, agentCount) ? 'working' : 'idle'} />
        <span className="-mt-0.5 text-xs font-medium tracking-tight">{name}</span>
      </div>
      <div className="ml-auto flex items-center gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-lg" className={FLOATING_CONTROL} disabled={!connected} onClick={onOverview} aria-label="Open overview">
              <LayoutGridIcon />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Overview</TooltipContent>
        </Tooltip>
        {hasTabs && !bench.open && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-lg" className={FLOATING_CONTROL} onClick={() => dispatch({ type: 'show' })} aria-label="Show work area" aria-controls="workbench" aria-expanded={false} aria-keyshortcuts="Control+J Meta+J">
                <PanelRightOpenIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Show work area</TooltipContent>
          </Tooltip>
        )}
      </div>
    </header>
  )
}

function ShellStage({ covered, showWelcome, state, name, scrollToEndRef, reply, retryMessage, showNotice, composerInset, refresh, suggest, onOpenWork }: {
  covered: boolean
  showWelcome: boolean
  state: ShellState
  name: string
  scrollToEndRef: RefObject<((animated?: boolean) => void) | null>
  reply: (message: ChatMessage, kind?: 'message' | 'group') => void
  retryMessage: ReturnType<typeof useTotState>['retryMessage']
  showNotice: (message: string) => void
  composerInset: number
  refresh: () => Promise<void>
  suggest: (text: string) => void
  onOpenWork: (workId: string) => void
}) {
  return (
    // The conversation never unmounts for the work area: a covering surface only makes it inert,
    // so its scroll position, follow state and highlighted target survive.
    <div className="relative flex min-h-0 flex-1" aria-hidden={covered || undefined} inert={covered}>
      {showWelcome ? (
        <div className="flex min-h-0 flex-1 overflow-y-auto">
          <Welcome state={state} name={name} onError={showNotice} onChanged={() => void refresh()} onSuggest={suggest} />
        </div>
      ) : (
        <div className="absolute inset-0 flex min-h-0 flex-col">
          <Conversation state={state} name={name} scrollToEndRef={scrollToEndRef} onReply={reply} onOpenWork={onOpenWork} onRetryMessage={id => void retryMessage(id).catch(error => showNotice(error.message))} composerInset={composerInset} />
        </div>
      )}
    </div>
  )
}

function pendingPanelKey(state: ShellState) {
  return state.connection?.environmentId ?? 'disconnected'
}

function ShellComposerDock({ composerOverlay, state, notice, onDismissNotice, latestWork, stage, name, showNotice, refresh, agentSnapshot, onOpenAgent, onOpenWork, composerRef, attachRef, activeWork, blocked, sendMessage, onSubmitted, replyTo, onClearReply }: {
  composerOverlay: RefObject<HTMLDivElement | null>
  state: ShellState
  notice: string | null
  onDismissNotice: () => void
  latestWork: ShellState['work'][number] | undefined
  stage: ReturnType<typeof setupStage>
  name: string
  showNotice: (message: string) => void
  refresh: () => Promise<void>
  agentSnapshot: ReturnType<typeof useAgents>
  onOpenAgent: (agent: Agent) => void
  onOpenWork: (workId: string) => void
  composerRef: RefObject<HTMLTextAreaElement | null>
  attachRef: RefObject<((files: File[]) => void) | null>
  activeWork: ShellState['work'][number] | undefined
  blocked: string | null
  sendMessage: ReturnType<typeof useTotState>['sendMessage']
  onSubmitted: () => void
  replyTo: ReplyTarget | null
  onClearReply: () => void
}) {
  const showWork = Boolean(latestWork) && stage === 'ready'
  return (
    // One composer node for every surface: the draft, caret, attachments and reply target never remount.
    <div ref={composerOverlay} data-chat-composer-overlay className="pointer-events-none absolute inset-x-0 bottom-0 z-30 px-3 pt-2 pb-[max(0.75rem,var(--tot-safe-bottom))] sm:px-6 sm:pb-[max(1.25rem,var(--tot-safe-bottom))]">
      <div className="tot-composer-shell mx-auto flex w-full max-w-3xl flex-col gap-2">
        <PendingInputPanel key={pendingPanelKey(state)} requests={state.pendingInputs ?? []} onChanged={refresh} />
        {notice && (
          <Alert variant="destructive" role="alert" className="pointer-events-auto">
            <AlertDescription>{notice}</AlertDescription>
            <AlertAction>
              <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={onDismissNotice}>
                <XIcon />
              </Button>
            </AlertAction>
          </Alert>
        )}
        {showWork && latestWork && <WorkNotice key={latestWork.id} work={latestWork} name={name} onError={showNotice} onOpen={() => onOpenWork(latestWork.id)} />}
        {/* The dock sits on the composer's straight top edge: a shared seam, no overlap. */}
        <div className="flex min-h-0 flex-col">
          <RunningAgents agents={listedAgents(agentSnapshot.data)} error={agentSnapshot.error} projects={discoveredProjects(state)} onOpen={onOpenAgent} onChanged={async () => { await Promise.all([agentSnapshot.load(), refresh()]) }} />
          <Composer
            ref={composerRef}
            attachRef={attachRef}
            state={state}
            name={name}
            activeWork={activeWork}
            runningAgent={agentSnapshot.data?.agents.find(agent => agent.ownedByTot && agent.runId)}
            blocked={blocked}
            onError={showNotice}
            onSent={() => void refresh()}
            sendMessage={sendMessage}
            onSubmitted={onSubmitted}
            replyTo={replyTo}
            onClearReply={onClearReply}
          />
        </div>
      </div>
    </div>
  )
}
