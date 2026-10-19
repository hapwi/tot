import { PendingInputPanel } from '@/components/pending-input'
import { ResultPreviewEntry } from '@/components/result-preview-entry'
import { createPortal } from 'react-dom'
import { post, type Agent } from '@/lib/api'
import { useTotStore } from '@/state/tot-store'
import { useAgentsSummary, useDiscoveryProjects } from '@/state/selectors'
import { RunningAgents } from '@/components/running-agents'
import { GoalCard } from '@/components/goal-card'
import { LocalNavigationContext } from '@/components/workbench/local-navigation'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { canUseNativeClient, machineRequest } from '@/lib/machines'
import { useStoreSelector } from '@/state/selectors'
import { usePreferences } from '@/components/preferences'
import { Button } from '@/components/ui/button'
import { nativeColorTokens } from '@/lib/native-theme'
import { totClientToken } from '@/lib/work-area-client'
import { linkNativeInput, nativeInputReference, type NativeInputReference } from '@/lib/native-input-link'
import { ConnectedProjectPicker, NativeWorkAreaContext, nativeWorkAreaViews } from '@/components/workbench/native-work-area'

// Unkeyed portals match by index, so a slot appearing earlier in T3's page would remount every later portal.
const portalKeys = new WeakMap<Element, string>()
const portalKey = (element: Element) => { let key = portalKeys.get(element); if (!key) portalKeys.set(element, key = crypto.randomUUID()); return key }

async function nativePost(path: string, input: object, signal?: AbortSignal) {
  const request = machineRequest(path)
  const response = await fetch(request.url, { method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store', headers: { ...request.headers, 'content-type': 'application/json', 'x-tot-request': '1' }, body: JSON.stringify(input), signal: signal ? AbortSignal.any([signal, request.signal]) : request.signal })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? 'Tot Code could not connect this window.')
  return result
}

export const canEmbedNativeChat = canUseNativeClient

/** T3's actual application owns the chat; Tot sends only its verified result-card data. */
export function NativeConversation({ onOpenWork }: { onOpenWork: (id: string) => void }) {
  const store = useTotStore()
  const projects = useDiscoveryProjects()
  const navigation = useContext(LocalNavigationContext)
  const workArea = useContext(NativeWorkAreaContext)
  const [nativeDocument, setDocument] = useState<Document | null>(null)
  const [nativeReady, setNativeReady] = useState(0)
  const [slots, setSlots] = useState<{ element: Element; identity: string }[]>([])
  const [hapstackPending, setHapstackPending] = useState(false)
  const [hapstackError, setHapstackError] = useState('')
  const { prefs } = usePreferences()
  const frame = useRef<HTMLIFrameElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [association, setAssociation] = useState<{ input: NativeInputReference; error: string | null; pending: boolean } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const session = useStoreSelector(state => state.meta?.coordinator?.session)
  const startupUrl = useRef(store.getState().meta?.nativeClientUrl)
  const harnessPending = useStoreSelector(state => state.meta?.harnessPending === true)
  const pendingInputs = useStoreSelector(state => state.pendingInputs)
  const agents = useAgentsSummary()
  const prs = useStoreSelector(state => state.pullRequests)
  const releases = useStoreSelector(state => state.releases)
  const displays = useStoreSelector(state => state.meta?.coordinator?.resultCardDisplays)
  const previews = useStoreSelector(state => state.meta?.coordinator?.resultPreviews)
  const messages = useStoreSelector(state => state.messages)
  const cardData = useMemo(() => {
    const anchors = new Map<string, string>()
    const prefix = `tot-chat-message:${session?.environmentId}:`
    for (const message of messages) if (message.role === 'assistant' && message.work_id && message.id.startsWith(prefix)) anchors.set(message.work_id, message.id.slice(prefix.length))
    return [...anchors].map(([workId, messageId]) => ({ messageId, workId, pullRequests: prs.filter(pr => pr.workId === workId || displays?.some(display => display.workId === workId && display.pullRequests.includes(pr.id))), releases: releases.filter(release => release.workId === workId || displays?.some(display => display.workId === workId && display.releases.includes(release.id))) }))
  }, [messages, prs, releases, displays, session?.environmentId])
  const cards = JSON.stringify(cardData)
  const workByMessage = useMemo(() => new Map(cardData.map(card => [card.messageId, card.workId])), [cardData])
  const associateInput = useCallback(async (input: NativeInputReference) => {
    setAssociation(current => ({ input, error: current?.input.id === input.id ? current.error : null, pending: true }))
    const failed = await linkNativeInput(input, { clientToken: totClientToken, post: nativePost })
    setAssociation(current => current?.input.id !== input.id ? current : failed ? { ...failed, pending: false } : null)
  }, [])
  const publish = () => {
    const styles = getComputedStyle(window.document.documentElement)
    const palette = Object.fromEntries(nativeColorTokens.map(token => [token, styles.getPropertyValue(`--${token}`).trim()]))
    frame.current?.contentWindow?.postMessage({ type: 'tot-result-cards', cards: JSON.parse(cards), theme: window.document.documentElement.classList.contains('dark') ? 'dark' : 'light', palette, hapstack: prefs.hapstack, hapstackPending, hapstackError, agentActivity: agents.count > 0 || pendingInputs.length > 0 }, location.origin)
  }
  useEffect(() => {
    if (!nativeDocument) return
    let scheduled = 0
    // Centers the companion on T3's conversation column, which narrows as its right panel opens or resizes.
    const root = window.document.documentElement
    let column: Element | null = null
    const center = () => {
      const rect = column?.getAttribute('data-chat-column-maximized-away') === 'false' ? column.getBoundingClientRect() : null
      if (rect?.width) root.style.setProperty('--tot-conversation-center', `${rect.left + rect.width / 2}px`)
      else root.style.removeProperty('--tot-conversation-center')
    }
    const resize = nativeDocument.defaultView ? new nativeDocument.defaultView.ResizeObserver(center) : null
    const read = () => {
      scheduled = 0
      const nextColumn = nativeDocument.querySelector('[data-chat-column-maximized-away]')
      if (nextColumn !== column) { if (column) resize?.unobserve(column); column = nextColumn; if (column) resize?.observe(column) }
      center()
      if (nativeDocument.querySelector('[data-testid="composer-editor"]')) window.dispatchEvent(new Event('tot-native-client-ready'))
      const next = [...nativeDocument.querySelectorAll('[data-tot-agent-slot], [data-tot-message-id], [data-tot-workarea-slot]')].map(element => ({ element, identity: element.getAttribute('data-tot-workarea-slot') ?? element.getAttribute('data-tot-message-id') ?? 'agents' }))
      setSlots(previous => previous.length === next.length && previous.every((slot, index) => slot.element === next[index].element && slot.identity === next[index].identity) ? previous : next)
    }
    const observer = new MutationObserver(() => { if (!scheduled) scheduled = requestAnimationFrame(read) })
    const outside = () => window.dispatchEvent(new Event('tot-conversation-interaction'))
    nativeDocument.addEventListener('pointerdown', outside, true)
    observer.observe(nativeDocument.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-tot-workarea-slot', 'data-tot-message-id', 'data-chat-column-maximized-away'] })
    read()
    return () => { observer.disconnect(); resize?.disconnect(); root.style.removeProperty('--tot-conversation-center'); cancelAnimationFrame(scheduled); nativeDocument.removeEventListener('pointerdown', outside, true) }
  }, [nativeDocument])
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== location.origin) return
      if (event.data?.type === 'tot-client-ready') setNativeReady(value => value + 1)
      if (event.data?.type === 'tot-shortcut') window.dispatchEvent(new CustomEvent('tot-shell-shortcut', { detail: event.data.command }))
      if (event.data?.type === 'tot-native-panel-state') workArea?.visibility(event.data.open === true, typeof event.data.id === 'string' ? event.data.id : null)
      if (event.data?.type === 'tot-close-workarea' && Array.isArray(event.data.ids) && event.data.ids.every((id: unknown) => typeof id === 'string')) workArea?.closed(event.data.ids, typeof event.data.activeId === 'string' ? event.data.activeId : null)
      if (event.data?.type === 'tot-pick-workarea' && nativeWorkAreaViews.includes(event.data.view)) frame.current?.contentWindow?.postMessage({ type: 'tot-open-workarea', id: `picker:${event.data.view}`, title: event.data.view === 'changes' ? 'Diff' : event.data.view === 'pull-requests' ? 'Pull requests' : event.data.view === 'changelog' ? 'Changelog' : 'Files' }, location.origin)
      if (event.data?.type === 'tot-hapstack-change' && typeof event.data.enabled === 'boolean' && !hapstackPending) {
        setHapstackPending(true); setHapstackError('')
        void post('/api/preferences', { hapstack: event.data.enabled }).then(() => store.refresh()).catch(error => setHapstackError(error.message)).finally(() => setHapstackPending(false))
      }
    }
    const browser = () => frame.current?.contentWindow?.postMessage({ type: 'tot-open-browser' }, location.origin)
    const closePanel = () => frame.current?.contentWindow?.postMessage({ type: 'tot-close-native-panel' }, location.origin)
    const togglePanel = () => frame.current?.contentWindow?.postMessage({ type: 'tot-toggle-workarea' }, location.origin)
    window.addEventListener('message', receive)
    window.addEventListener('tot-open-native-browser', browser)
    window.addEventListener('tot-close-native-panel', closePanel)
    window.addEventListener('tot-toggle-native-panel', togglePanel)
    return () => { window.removeEventListener('message', receive); window.removeEventListener('tot-open-native-browser', browser); window.removeEventListener('tot-close-native-panel', closePanel); window.removeEventListener('tot-toggle-native-panel', togglePanel) }
  }, [store, hapstackPending, workArea?.visibility, workArea?.closed])
  useEffect(() => {
    if (harnessPending || !workArea?.bench.open || !workArea.bench.activeId || !nativeDocument) return
    const surface = workArea.bench.surfaces.find(item => item.id === workArea.bench.activeId)
    if (!surface) return
    const title = surface.kind === 'file' ? surface.path.split('/').pop() : surface.kind === 'project' ? `${projects.find(project => project.id === surface.projectId)?.title ?? 'Project'} · ${surface.view === 'changes' ? 'Diff' : surface.view}` : surface.kind === 'changelog' ? 'Changelog' : surface.kind === 'agent' ? surface.agent.title : surface.kind === 'work' ? 'Assignment' : 'Tot activity'
    frame.current?.contentWindow?.postMessage({ type: 'tot-open-workarea', id: surface.id, title }, location.origin)
  }, [workArea?.bench.open, workArea?.bench.activeId, nativeDocument, nativeReady, harnessPending])
  useEffect(() => {
    const associate = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== location.origin || event.data?.type !== 'tot-native-input') return
      const input = nativeInputReference(event.data, session)
      if (input) void associateInput(input)
    }
    window.addEventListener('message', associate)
    return () => window.removeEventListener('message', associate)
  }, [session?.environmentId, session?.threadId, associateInput])
  useEffect(() => {
    const observer = new MutationObserver(publish)
    const ready = (event: MessageEvent) => { if (event.source === frame.current?.contentWindow && event.origin === location.origin && event.data?.type === 'tot-client-ready') publish() }
    window.addEventListener('message', ready)
    observer.observe(window.document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-tot-color'] })
    publish()
    return () => { observer.disconnect(); window.removeEventListener('message', ready) }
  }, [cards, url, prefs.theme, prefs.hapstack, hapstackPending, hapstackError, agents.count, pendingInputs.length])
  useEffect(() => {
    const insert = (event: Event) => {
      const detail = (event as CustomEvent<{ text: string; replace: boolean }>).detail
      frame.current?.contentWindow?.postMessage({ type: 'tot-composer-insert', ...detail, environmentId: session?.environmentId, threadId: session?.threadId }, location.origin)
    }
    window.addEventListener('tot-composer-insert', insert)
    return () => window.removeEventListener('tot-composer-insert', insert)
  }, [session?.environmentId, session?.threadId])
  useEffect(() => {
    const abort = new AbortController()
    setError(null)
    const initial = attempt === 0 && startupUrl.current ? Promise.resolve({ url: startupUrl.current, threadId: session?.threadId, environmentId: session?.environmentId }) : nativePost('/api/chat/browser-session', {}, abort.signal)
    void initial.then(result => {
      if (result.threadId !== session?.threadId || result.environmentId !== session?.environmentId) throw new Error('The Tot thread identity changed. Reload to reconnect.')
      if (!abort.signal.aborted) setUrl(result.url)
    }).catch(error => { if (!abort.signal.aborted) setError(error.message) })
    return () => abort.abort()
  }, [attempt, session?.threadId, session?.environmentId])
  const renderWorkArea = (slot: Element) => {
    if (harnessPending) return <p role="status" className="p-4 text-sm text-muted-foreground">Restoring work area…</p>
    const id = slot.getAttribute('data-tot-workarea-slot') ?? ''
    const picker = id.startsWith('picker:') ? nativeWorkAreaViews.find(view => id === `picker:${view}`) : null
    if (picker && workArea) return <ConnectedProjectPicker view={picker} context={workArea.add} />
    const surface = workArea?.bench.surfaces.find(item => item.id === id)
    return <div id="workbench-surface" className="flex min-h-0 flex-1 flex-col">{surface && workArea ? workArea.render(surface) : <p className="p-4 text-sm text-muted-foreground">This project view is no longer available. Choose a connected project from the + menu.</p>}</div>
  }
  if (error) return <div role="alert" className="m-auto flex max-w-sm flex-col items-center gap-3 p-6 text-sm"><p>{error}</p><Button onClick={() => setAttempt(value => value + 1)}>Reconnect</Button></div>
  return url ? <div className="flex h-full min-h-0 w-full flex-1 flex-col"><iframe ref={frame} src={url} title="Tot Code thread" onLoad={() => { setDocument(frame.current?.contentDocument ?? null); publish() }} allow="clipboard-read; clipboard-write" className="h-full min-h-0 w-full flex-1 border-0" />{association?.error && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-2 text-xs text-destructive"><p className="min-w-0 flex-1">{association.error}</p><Button size="sm" variant="outline" disabled={association.pending} onClick={() => void associateInput(association.input)}>{association.pending ? 'Reconnecting…' : 'Retry work-area connection'}</Button></div>}{slots.map(({ element: slot }) => createPortal(slot.hasAttribute('data-tot-workarea-slot') ? renderWorkArea(slot) : slot.hasAttribute('data-tot-agent-slot') ? <><PendingInputPanel requests={pendingInputs} onChanged={store.refresh} /><RunningAgents native projects={projects} onOpen={(agent: Agent) => navigation?.thread(agent.threadId)} onChanged={store.refresh} /></> : <>{workByMessage.has(slot.getAttribute('data-tot-message-id') ?? '') ? <><GoalCard workId={workByMessage.get(slot.getAttribute('data-tot-message-id') ?? '')!} onOpen={onOpenWork} />{previews?.filter(preview => preview.displayWorkId === workByMessage.get(slot.getAttribute('data-tot-message-id') ?? '')).map(preview => <ResultPreviewEntry key={preview.id} id={preview.id} title={preview.title} />)}</> : null}</>, slot, portalKey(slot)))}</div> : <div role="status" aria-live="polite" className="sr-only">Connecting to your conversation…</div>
}
