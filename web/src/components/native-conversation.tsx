import { useEffect, useMemo, useRef, useState } from 'react'
import { currentMachine, machineRequest } from '@/lib/machines'
import { useStoreSelector } from '@/state/selectors'
import { usePreferences } from '@/components/preferences'
import { Spinner } from '@/components/ui/spinner'
import { Button } from '@/components/ui/button'
import { nativeColorTokens } from '@/lib/native-theme'

export const canEmbedNativeChat = () => {
  const machine = currentMachine()
  return !machine || machine.endpoint === location.origin && machine.scopes.includes('work:manage')
}

/** T3's actual application owns the chat; Tot sends only its verified result-card data. */
export function NativeConversation() {
  const { prefs } = usePreferences()
  const frame = useRef<HTMLIFrameElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const session = useStoreSelector(state => state.meta?.coordinator?.session)
  const prs = useStoreSelector(state => state.pullRequests)
  const releases = useStoreSelector(state => state.releases)
  const displays = useStoreSelector(state => state.meta?.coordinator?.resultCardDisplays)
  const messages = useStoreSelector(state => state.messages)
  const cards = useMemo(() => {
    const anchors = new Map<string, string>()
    const prefix = `tot-chat-message:${session?.environmentId}:`
    for (const message of messages) if (message.role === 'assistant' && message.work_id && message.id.startsWith(prefix)) anchors.set(message.work_id, message.id.slice(prefix.length))
    return JSON.stringify([...anchors].map(([workId, messageId]) => ({ messageId, pullRequests: prs.filter(pr => pr.workId === workId || displays?.some(display => display.workId === workId && display.pullRequests.includes(pr.id))), releases: releases.filter(release => release.workId === workId || displays?.some(display => display.workId === workId && display.releases.includes(release.id))) })).filter(card => card.pullRequests.length || card.releases.length))
  }, [messages, prs, releases, displays, session?.environmentId])
  const publish = () => {
    const styles = getComputedStyle(document.documentElement)
    const palette = Object.fromEntries(nativeColorTokens.map(token => [token, styles.getPropertyValue(`--${token}`).trim()]))
    frame.current?.contentWindow?.postMessage({ type: 'tot-result-cards', cards: JSON.parse(cards), theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light', palette }, location.origin)
  }
  useEffect(() => {
    const observer = new MutationObserver(publish)
    const ready = (event: MessageEvent) => { if (event.source === frame.current?.contentWindow && event.origin === location.origin && event.data?.type === 'tot-client-ready') publish() }
    window.addEventListener('message', ready)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-tot-color'] })
    publish()
    return () => { observer.disconnect(); window.removeEventListener('message', ready) }
  }, [cards, url, prefs.theme])
  useEffect(() => {
    const insert = (event: Event) => {
      const detail = (event as CustomEvent<{ text: string; replace: boolean }>).detail
      frame.current?.contentWindow?.postMessage({ type: 'tot-composer-insert', ...detail, environmentId: session?.environmentId, threadId: session?.threadId }, location.origin)
    }
    window.addEventListener('tot-composer-insert', insert)
    return () => window.removeEventListener('tot-composer-insert', insert)
  }, [session?.environmentId, session?.threadId])
  useEffect(() => {
    const request = machineRequest('/api/chat/browser-session')
    const abort = new AbortController()
    setError(null)
    void fetch(request.url, { method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store', headers: { ...request.headers, 'content-type': 'application/json', 'x-tot-request': '1' }, body: '{}', signal: AbortSignal.any([abort.signal, request.signal]) }).then(async response => {
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Tot Code could not open its native thread.')
      if (result.threadId !== session?.threadId || result.environmentId !== session?.environmentId) throw new Error('The Tot thread identity changed. Reload to reconnect.')
      setUrl(result.url)
    }).catch(error => { if (!abort.signal.aborted) setError(error.message) })
    return () => abort.abort()
  }, [attempt, session?.threadId, session?.environmentId])
  if (error) return <div role="alert" className="m-auto flex max-w-sm flex-col items-center gap-3 p-6 text-sm"><p>{error}</p><Button onClick={() => setAttempt(value => value + 1)}>Reconnect</Button></div>
  return url ? <iframe ref={frame} src={url} title="Tot Code thread" onLoad={publish} allow="clipboard-read; clipboard-write" className="h-full min-h-0 w-full flex-1 border-0" /> : <div role="status" className="m-auto"><Spinner /></div>
}
