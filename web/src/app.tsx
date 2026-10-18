import { machineStorageKey } from '@/lib/machines'
import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { LayoutGridIcon, XIcon } from 'lucide-react'

import { getJson, isConnected, terminalStatuses, type Agent, type AgentsResponse, type ChatMessage, type Overview as OverviewData, type Project } from '@/lib/api'
import { useTotState } from '@/hooks/use-tot-state'
import { useAgents } from '@/hooks/use-agents'
import { useVisualViewport } from '@/hooks/use-visual-viewport'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentThreadView } from '@/components/agent-thread'
import { RunningAgents } from '@/components/running-agents'
import { Companion } from '@/components/companion'
import { AppSidebar } from '@/components/app-sidebar'
import { Composer, type ReplyTarget } from '@/components/composer'
import { Conversation } from '@/components/conversation'
import { excerpt } from '@/lib/excerpt'
import { PendingInputPanel } from '@/components/pending-input'
import { OverviewPanel, type OverviewPanelMode } from '@/components/overview-panel'
import { Routines } from '@/components/routines'
import { PreferencesProvider, usePreferences } from '@/components/preferences'
import { ProjectSheet } from '@/components/project-sheet'
import { SettingsDialog, type SettingsTab } from '@/components/settings-dialog'
import { Welcome } from '@/components/welcome'
import { setupStage } from '@/lib/setup-stage'
import { WorkNotice } from '@/components/work-status'
import { cn } from '@/lib/utils'

import { hasLiveExecution, isExecuting, isAgentExecuting } from '../../src/work-execution'

type View = 'chat' | 'routines'

const IDLE_MS = 15 * 60 * 1000
// Every floating header control shares one size and icon size on both sides.
const FLOATING_CONTROL = 'pointer-events-auto h-9 min-w-9 rounded-xl border border-border/50 bg-card/90 shadow-sm backdrop-blur-md [&_svg]:size-[18px]!'

type ShellState = NonNullable<ReturnType<typeof useTotState>['state']>

function shellFrame(state: ShellState, nickname: string, ui: { settingsOpen: boolean; project: Project | null; agentView: Agent | null; overviewMode: OverviewPanelMode; view: View }) {
  const name = nickname.trim() || 'Tot'
  const stage = setupStage(state)
  const activeWork = state.work.find(hasLiveExecution)
  const latestWork = activeWork ?? state.work.find((work) => !terminalStatuses.has(work.status) || (work.error && !work.result))
  const blocked = stage === 'connect' ? 'Connect T3 to start…' : stage === 'discover' ? 'Waiting for T3 discovery…' : stage === 'model' ? 'Choose a lead model to start…' : null
  const showWelcome = stage !== 'ready' || state.messages.length === 0
  const blockIdle = ui.settingsOpen || Boolean(ui.project) || Boolean(ui.agentView) || ui.overviewMode !== 'closed' || ui.view !== 'chat' || !isConnected(state)
  return { name, stage, activeWork, latestWork, blocked, showWelcome, blockIdle }
}

function chatCovered(view: View, agentView: Agent | null, showWelcome: boolean) {
  return view !== 'chat' || Boolean(agentView) || showWelcome
}

function chatDisplaced(view: View, agentView: Agent | null) {
  return view !== 'chat' || Boolean(agentView)
}

function shellHeading(view: View, agentView: Agent | null, name: string) {
  if (view === 'routines') return 'Routines'
  if (agentView) return `Viewing agent: ${agentView.title}`
  return `Conversation with ${name}`
}

function companionWorking(activeWork: ShellState['work'][number] | undefined, agentCount: number) {
  return Boolean(activeWork && isExecuting(activeWork)) || agentCount > 0
}

function visibleAgentCount(data: AgentsResponse | null | undefined) {
  return data?.agents.filter(isAgentExecuting).length ?? 0
}

function listedAgents(data: AgentsResponse | null | undefined) {
  return [...data?.agents ?? [], ...data?.paused ?? []]
}

function ownedRunningAgent(data: AgentsResponse | null | undefined) {
  return data?.agents.find(agent => agent.ownedByTot && agent.runId)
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

function Shell({ state, live, refresh, sendMessage, retryMessage }: { state: NonNullable<ReturnType<typeof useTotState>['state']>; live: boolean; refresh: () => Promise<void>; sendMessage: ReturnType<typeof useTotState>['sendMessage']; retryMessage: ReturnType<typeof useTotState>['retryMessage'] }) {
  useVisualViewport()
  const { prefs } = usePreferences()
  const [view, setView] = useState<View>('chat')
  const [overviewMode, setOverviewMode] = useState<OverviewPanelMode>('closed')
  const overviewToggle = useRef<HTMLButtonElement>(null)
  const [overview, setOverview] = useState<OverviewData | null>(null)
  const [overviewLoading, setOverviewLoading] = useState(false)
  const [overviewError, setOverviewError] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('tot')
  const [project, setProject] = useState<Project | null>(null)
  // A worker thread shown read-only in place of the conversation; the chat and its draft stay mounted.
  const [agentView, setAgentView] = useState<Agent | null>(null)
  const conversationPane = useRef<HTMLDivElement>(null)
  const composerOverlay = useRef<HTMLDivElement>(null)
  const [composerInset, setComposerInset] = useState(0)
  // T3 ChatView measures the overlay; the timeline reserves only its actual footprint.
  // The observer runs after layout and before paint; committing synchronously keeps the timeline
  // footer and its scroll-to-end in the same frame as the composer's new geometry.
  useEffect(() => {
    const node = composerOverlay.current
    if (!node || view !== 'chat' || agentView) return
    const measure = () => setComposerInset(Math.ceil(node.getBoundingClientRect().height))
    const observer = new ResizeObserver(() => flushSync(measure))
    observer.observe(node); measure()
    return () => observer.disconnect()
  }, [view, agentView])
  const frozenChatHeight = useRef<number | undefined>(undefined)
  const openAgent = (agent: Agent) => {
    frozenChatHeight.current = conversationPane.current?.clientHeight
    setView('chat')
    setAgentView(agent)
  }
  const [notice, setNotice] = useState<string | null>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  // A reply target persists like the draft, independently of its text and files.
  const REPLY_KEY = machineStorageKey('tot:replyTo')
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(() => { try { return JSON.parse(localStorage.getItem(REPLY_KEY) ?? 'null') } catch { return null } })
  const reply = (message: ChatMessage, kind: 'message' | 'group' = 'message') => {
    const next: ReplyTarget = { id: message.id, text: excerpt(kind === 'group' ? state.messages.find(item => item.id === message.work_id) ?? message : message).slice(0, 240), kind, workId: message.work_id ?? undefined }
    setReplyTo(next)
    localStorage.setItem(REPLY_KEY, JSON.stringify(next))
    composerRef.current?.focus()
  }
  const clearReply = useCallback(() => { setReplyTo(null); localStorage.removeItem(REPLY_KEY) }, [])
  const scrollToEndRef = useRef<((animated?: boolean) => void) | null>(null)

  const agentSnapshot = useAgents(isConnected(state), state.work.map(work => `${work.id}:${work.status}`).join('|'))
  const { name, stage, activeWork, latestWork, blocked, showWelcome, blockIdle } = shellFrame(state, prefs.nickname, { settingsOpen, project, agentView, overviewMode, view })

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

  const openOverview = useCallback((auto = false) => {
    setOverviewMode(auto ? 'idle' : 'manual')
    void loadOverview()
  }, [loadOverview])
  const closeOverview = useCallback(() => {
    setOverviewMode('closed')
  }, [])
  const toggleOverview = () => overviewMode === 'closed' ? openOverview() : closeOverview()
  const openView = useCallback((next: View) => {
    frozenChatHeight.current = conversationPane.current?.clientHeight
    setView(next)
    setAgentView(null)
  }, [])

  // Overview appears after 15 minutes without typing, clicking, scrolling or touching.
  const blockIdleRef = useRef(blockIdle)
  useEffect(() => {
    blockIdleRef.current = blockIdle
  }, [blockIdle])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!blockIdleRef.current && !document.querySelector('[role="dialog"]')) openOverview(true)
      }, IDLE_MS)
    }
    const events = ['pointerdown', 'keydown', 'input', 'wheel', 'touchstart'] as const
    for (const event of events) document.addEventListener(event, arm, { passive: true, capture: true })
    arm()
    return () => {
      clearTimeout(timer)
      for (const event of events) document.removeEventListener(event, arm, { capture: true })
    }
  }, [openOverview])

  function openSettings(tab: SettingsTab = 'tot') {
    setSettingsTab(tab)
    setSettingsOpen(true)
  }

  function suggest(text: string) {
    const input = composerRef.current
    if (!input) return
    // Route through the native setter so React's onChange (and draft saving) runs.
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.focus()
  }

  return (
    <SidebarProvider defaultOpen={false} className="tot-viewport min-h-0" style={{ '--sidebar-width': '14rem' } as CSSProperties}>
      <AppSidebar
        state={state}
        name={name}
        view={view}
        overviewOpen={overviewMode !== 'closed'}
        onOverviewToggle={toggleOverview}
        activeWork={activeWork}
        agents={agentSnapshot.data?.agents}
        selectedProjectId={project?.id}
        live={live}
        onView={(next) => openView(next)}
        onSettings={() => openSettings()}
        onProject={setProject}
      />
      <SidebarInset className="relative min-h-0 min-w-0 flex-row overflow-hidden">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <ShellHeader view={view} agentView={agentView} name={name} showWelcome={showWelcome} activeWork={activeWork} agentCount={visibleAgentCount(agentSnapshot.data)} connected={isConnected(state)} overviewMode={overviewMode} overviewToggle={overviewToggle} onToggleOverview={toggleOverview} />
        <ShellStage view={view} agentView={agentView} showWelcome={showWelcome} state={state} name={name} conversationPane={conversationPane} frozenChatHeight={frozenChatHeight} scrollToEndRef={scrollToEndRef} reply={reply} retryMessage={retryMessage} showNotice={showNotice} composerInset={composerInset} refresh={refresh} suggest={suggest} openView={openView} onCloseAgent={() => setAgentView(null)} />
        <ShellComposerDock view={view} agentView={agentView} composerOverlay={composerOverlay} state={state} notice={notice} onDismissNotice={() => setNotice(null)} latestWork={latestWork} stage={stage} name={name} showNotice={showNotice} refresh={refresh} agentSnapshot={agentSnapshot} openAgent={openAgent} composerRef={composerRef} activeWork={activeWork} blocked={blocked} sendMessage={sendMessage} onSubmitted={() => scrollToEndRef.current?.()} replyTo={replyTo} onClearReply={clearReply} />
        </div>
        <OverviewPanel triggerRef={overviewToggle} mode={overviewMode} data={overview} loading={overviewLoading} error={overviewError}
          onRefresh={() => void loadOverview(true)} onClose={closeOverview} />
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
      <ProjectSheet project={project} state={state} name={name} onOpenChange={(open) => !open && setProject(null)} />
    </SidebarProvider>
  )
}

function ShellHeader({ view, agentView, name, showWelcome, activeWork, agentCount, connected, overviewMode, overviewToggle, onToggleOverview }: {
  view: View
  agentView: Agent | null
  name: string
  showWelcome: boolean
  activeWork: ShellState['work'][number] | undefined
  agentCount: number
  connected: boolean
  overviewMode: OverviewPanelMode
  overviewToggle: RefObject<HTMLButtonElement | null>
  onToggleOverview: () => void
}) {
  const hidden = chatCovered(view, agentView, showWelcome)
  const overviewLabel = overviewMode === 'closed' ? 'Open overview' : 'Close overview'
  return (
    <header className="pointer-events-none absolute inset-x-0 top-[var(--tot-safe-top)] z-10 flex items-start gap-2 px-3 pt-3">
      <SidebarTrigger className={cn(FLOATING_CONTROL, 'size-9')} />
      <h1 className="sr-only">{shellHeading(view, agentView, name)}</h1>
      {/* Floats above the chat with a localized, faded backdrop; hidden on welcome, which shows the companion large. */}
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute top-2.5 left-1/2 isolate flex -translate-x-1/2 flex-col items-center',
          hidden && 'invisible',
        )}
      >
        <span className="absolute -inset-x-8 -inset-y-4 -z-10 rounded-full bg-background/30 backdrop-blur-md [mask-image:radial-gradient(ellipse,black_35%,transparent_72%)]" />
        <Companion className="size-16" mood={companionWorking(activeWork, agentCount) ? 'working' : 'idle'} />
        <span className="-mt-0.5 text-xs font-medium tracking-tight">{name}</span>
      </div>
      <div className="ml-auto flex items-center gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-lg"
              className={FLOATING_CONTROL}
              disabled={!connected}
              ref={overviewToggle}
              onClick={onToggleOverview}
              aria-label={overviewLabel}
              aria-expanded={overviewMode !== 'closed'}
              aria-controls="overview-panel"
            >
              <LayoutGridIcon />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Overview</TooltipContent>
        </Tooltip>
      </div>
    </header>
  )
}

function ShellStageBody({ view, agentView, showWelcome, state, name, showNotice, refresh, suggest, openView, onCloseAgent }: {
  view: View
  agentView: Agent | null
  showWelcome: boolean
  state: ShellState
  name: string
  showNotice: (message: string) => void
  refresh: () => Promise<void>
  suggest: (text: string) => void
  openView: (next: View) => void
  onCloseAgent: () => void
}) {
  if (view === 'routines') return <Routines projects={discoveredProjects(state)} onClose={() => openView('chat')} />
  if (agentView) return <AgentThreadView key={`${state.connection?.environmentId ?? state.connection?.endpoint}:${agentView.threadId}`} environmentKey={`${state.connection?.endpoint}:${state.connection?.environmentId ?? ''}`} agent={agentView} onBack={onCloseAgent} />
  if (!showWelcome) return null
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto">
      <Welcome state={state} name={name} onError={showNotice} onChanged={() => void refresh()} onSuggest={suggest} />
    </div>
  )
}

function ShellStage({ view, agentView, showWelcome, state, name, conversationPane, frozenChatHeight, scrollToEndRef, reply, retryMessage, showNotice, composerInset, refresh, suggest, openView, onCloseAgent }: {
  view: View
  agentView: Agent | null
  showWelcome: boolean
  state: ShellState
  name: string
  conversationPane: RefObject<HTMLDivElement | null>
  frozenChatHeight: RefObject<number | undefined>
  scrollToEndRef: RefObject<((animated?: boolean) => void) | null>
  reply: (message: ChatMessage, kind?: 'message' | 'group') => void
  retryMessage: ReturnType<typeof useTotState>['retryMessage']
  showNotice: (message: string) => void
  composerInset: number
  refresh: () => Promise<void>
  suggest: (text: string) => void
  openView: (next: View) => void
  onCloseAgent: () => void
}) {
  const covered = chatCovered(view, agentView, showWelcome)
  const displaced = chatDisplaced(view, agentView)
  return (
    <div className="relative flex min-h-0 flex-1">
      {/* Keep the measured chat pane mounted behind other views. Its frozen height
          prevents a hidden composer from clamping the reader's scroll to the end. */}
      <div ref={conversationPane}
        aria-hidden={covered}
        inert={covered}
        className={cn('absolute inset-0 flex min-h-0 flex-col', covered && 'invisible pointer-events-none')}
        style={displaced ? { height: frozenChatHeight.current, bottom: 'auto' } : undefined}>
        {!showWelcome && <Conversation state={state} name={name} scrollToEndRef={scrollToEndRef} onReply={reply} onRetryMessage={id => void retryMessage(id).catch(error => showNotice(error.message))} composerInset={composerInset} />}
      </div>
      <ShellStageBody view={view} agentView={agentView} showWelcome={showWelcome} state={state} name={name} showNotice={showNotice} refresh={refresh} suggest={suggest} openView={openView} onCloseAgent={onCloseAgent} />
    </div>
  )
}

function pendingPanelKey(state: ShellState) {
  return state.connection?.environmentId ?? 'disconnected'
}

function ShellComposerDock({ view, agentView, composerOverlay, state, notice, onDismissNotice, latestWork, stage, name, showNotice, refresh, agentSnapshot, openAgent, composerRef, activeWork, blocked, sendMessage, onSubmitted, replyTo, onClearReply }: {
  view: View
  agentView: Agent | null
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
  openAgent: (agent: Agent) => void
  composerRef: RefObject<HTMLTextAreaElement | null>
  activeWork: ShellState['work'][number] | undefined
  blocked: string | null
  sendMessage: ReturnType<typeof useTotState>['sendMessage']
  onSubmitted: () => void
  replyTo: ReplyTarget | null
  onClearReply: () => void
}) {
  const hidden = chatDisplaced(view, agentView)
  const showWork = Boolean(latestWork) && stage === 'ready'
  return (
    // The composer stays mounted across views so the draft and caret survive.
    <div ref={composerOverlay} data-chat-composer-overlay className={hidden ? 'hidden' : 'pointer-events-none absolute inset-x-0 bottom-0 z-10 px-3 pt-2 pb-[max(0.75rem,var(--tot-safe-bottom))] sm:px-6 sm:pb-[max(1.25rem,var(--tot-safe-bottom))]'}>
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
        {showWork && latestWork && <WorkNotice key={latestWork.id} work={latestWork} name={name} onError={showNotice} />}
        {/* The dock sits on the composer's straight top edge: a shared seam, no overlap. */}
        <div className="flex min-h-0 flex-col">
          <RunningAgents agents={listedAgents(agentSnapshot.data)} error={agentSnapshot.error} projects={discoveredProjects(state)} onOpen={openAgent} onChanged={async () => { await Promise.all([agentSnapshot.load(), refresh()]) }} />
          <Composer
            ref={composerRef}
            state={state}
            name={name}
            activeWork={activeWork}
            runningAgent={ownedRunningAgent(agentSnapshot.data)}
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
