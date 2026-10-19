import { PendingInputPanel } from '@/components/pending-input'
import { ResultPreviewEntry } from '@/components/result-preview-entry'
import { createPortal } from 'react-dom'
import { post, type Agent } from '@/lib/api'
import { useTotStore } from '@/state/tot-store'
import { useDiscoveryProjects } from '@/state/selectors'
import { RunningAgents } from '@/components/running-agents'
import { GoalCard } from '@/components/goal-card'
import { LocalNavigationContext } from '@/components/workbench/local-navigation'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { currentMachine, machineRequest } from '@/lib/machines'
import { useStoreSelector } from '@/state/selectors'
import { usePreferences } from '@/components/preferences'
import { Spinner } from '@/components/ui/spinner'
import { Button } from '@/components/ui/button'
import { nativeColorTokens } from '@/lib/native-theme'
import { totClientToken } from '@/lib/work-area-client'

async function nativePost(path: string, input: object, signal?: AbortSignal) {
  const request = machineRequest(path)
  const response = await fetch(request.url, { method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store', headers: { ...request.headers, 'content-type': 'application/json', 'x-tot-request': '1' }, body: JSON.stringify(input), signal: signal ? AbortSignal.any([signal, request.signal]) : request.signal })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? 'Tot Code could not connect this window.')
  return result
}

export const canEmbedNativeChat = () => {
  const machine = currentMachine()
  return !machine || machine.endpoint === location.origin && machine.scopes.includes('work:manage')
}

/** T3's actual application owns the chat; Tot sends only its verified result-card data. */
export function NativeConversation({ onOpenWork }: { onOpenWork: (id: string) => void }) {
  const store = useTotStore()
  const projects = useDiscoveryProjects()
  const navigation = useContext(LocalNavigationContext)
  const [nativeDocument, setDocument] = useState<Document | null>(null)
  const [slots, setSlots] = useState<Element[]>([])
  const [hapstackPending, setHapstackPending] = useState(false)
  const [hapstackError, setHapstackError] = useState('')
  const { prefs } = usePreferences()
  const frame = useRef<HTMLIFrameElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [associationError, setAssociationError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const session = useStoreSelector(state => state.meta?.coordinator?.session)
  const pendingInputs = useStoreSelector(state => state.pendingInputs)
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
  const publish = () => {
    const styles = getComputedStyle(window.document.documentElement)
    const palette = Object.fromEntries(nativeColorTokens.map(token => [token, styles.getPropertyValue(`--${token}`).trim()]))
    frame.current?.contentWindow?.postMessage({ type: 'tot-result-cards', cards: JSON.parse(cards), theme: window.document.documentElement.classList.contains('dark') ? 'dark' : 'light', palette, hapstack: prefs.hapstack, hapstackPending, hapstackError }, location.origin)
  }
  useEffect(() => {
    if (!nativeDocument) return
    let scheduled = 0
    const read = () => {
      scheduled = 0
      const next = [...nativeDocument.querySelectorAll('[data-tot-agent-slot], [data-tot-message-id]')]
      setSlots(previous => previous.length === next.length && previous.every((element, index) => element === next[index]) ? previous : next)
    }
    const observer = new MutationObserver(() => { if (!scheduled) scheduled = requestAnimationFrame(read) })
    observer.observe(nativeDocument.body, { childList: true, subtree: true })
    read()
    return () => { observer.disconnect(); cancelAnimationFrame(scheduled) }
  }, [nativeDocument])
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== location.origin) return
      if (event.data?.type === 'tot-shortcut') window.dispatchEvent(new CustomEvent('tot-shell-shortcut', { detail: event.data.command }))
      if (event.data?.type === 'tot-native-panel-open') window.dispatchEvent(new Event('tot-native-panel-open'))
      if (event.data?.type === 'tot-hapstack-change' && typeof event.data.enabled === 'boolean' && !hapstackPending) {
        setHapstackPending(true); setHapstackError('')
        void post('/api/preferences', { hapstack: event.data.enabled }).then(() => store.refresh()).catch(error => setHapstackError(error.message)).finally(() => setHapstackPending(false))
      }
    }
    const browser = () => frame.current?.contentWindow?.postMessage({ type: 'tot-open-browser' }, location.origin)
    const closePanel = () => frame.current?.contentWindow?.postMessage({ type: 'tot-close-native-panel' }, location.origin)
    window.addEventListener('message', receive)
    window.addEventListener('tot-open-native-browser', browser)
    window.addEventListener('tot-close-native-panel', closePanel)
    return () => { window.removeEventListener('message', receive); window.removeEventListener('tot-open-native-browser', browser); window.removeEventListener('tot-close-native-panel', closePanel) }
  }, [store, hapstackPending])
  useEffect(() => {
    const associate = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== location.origin || event.data?.type !== 'tot-native-input') return
      if (event.data.environmentId !== session?.environmentId || event.data.threadId !== session?.threadId) return
      void totClientToken().then(clientToken => nativePost('/api/chat/input-client', { clientToken, id: event.data.messageId, environmentId: session.environmentId, threadId: session.threadId })).then(() => setAssociationError(null)).catch(reason => setAssociationError(`The message was submitted, but its work-area connection failed: ${reason.message}`))
    }
    window.addEventListener('message', associate)
    return () => window.removeEventListener('message', associate)
  }, [session?.environmentId, session?.threadId])
  useEffect(() => {
    const observer = new MutationObserver(publish)
    const ready = (event: MessageEvent) => { if (event.source === frame.current?.contentWindow && event.origin === location.origin && event.data?.type === 'tot-client-ready') publish() }
    window.addEventListener('message', ready)
    observer.observe(window.document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-tot-color'] })
    publish()
    return () => { observer.disconnect(); window.removeEventListener('message', ready) }
  }, [cards, url, prefs.theme, prefs.hapstack, hapstackPending, hapstackError])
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
    void totClientToken().then(() => nativePost('/api/chat/browser-session', {}, abort.signal)).then(result => {
      if (result.threadId !== session?.threadId || result.environmentId !== session?.environmentId) throw new Error('The Tot thread identity changed. Reload to reconnect.')
      setUrl(result.url)
    }).catch(error => { if (!abort.signal.aborted) setError(error.message) })
    return () => abort.abort()
  }, [attempt, session?.threadId, session?.environmentId])
  if (error) return <div role="alert" className="m-auto flex max-w-sm flex-col items-center gap-3 p-6 text-sm"><p>{error}</p><Button onClick={() => setAttempt(value => value + 1)}>Reconnect</Button></div>
  return url ? <div className="flex h-full min-h-0 w-full flex-1 flex-col"><iframe ref={frame} src={url} title="Tot Code thread" onLoad={() => { setDocument(frame.current?.contentDocument ?? null); publish() }} allow="clipboard-read; clipboard-write" className="h-full min-h-0 w-full flex-1 border-0" />{associationError && <p role="alert" className="shrink-0 px-4 py-2 text-xs text-destructive">{associationError}</p>}{slots.map(slot => createPortal(slot.hasAttribute('data-tot-agent-slot') ? <><PendingInputPanel requests={pendingInputs} onChanged={store.refresh} /><RunningAgents projects={projects} onOpen={(agent: Agent) => navigation?.thread(agent.threadId)} onChanged={store.refresh} /></> : <>{workByMessage.has(slot.getAttribute('data-tot-message-id') ?? '') ? <><GoalCard workId={workByMessage.get(slot.getAttribute('data-tot-message-id') ?? '')!} onOpen={onOpenWork} />{previews?.filter(preview => preview.displayWorkId === workByMessage.get(slot.getAttribute('data-tot-message-id') ?? '')).map(preview => <ResultPreviewEntry key={preview.id} id={preview.id} title={preview.title} />)}</> : null}</>, slot))}</div> : <div role="status" className="m-auto"><Spinner /></div>
}
