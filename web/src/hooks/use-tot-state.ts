import { useCallback, useEffect, useRef, useState } from 'react'

import { getJson, type TotState } from '@/lib/api'
import { useOutgoingMessages } from '@/hooks/use-outgoing-messages'

// Loads /api/state and refetches whenever the backend signals a change.
// EventSource reconnects on its own; every (re)open triggers a fresh read.
export function useTotState() {
  const [state, setState] = useState<TotState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [live, setLive] = useState(false)
  const inflight = useRef<Promise<void> | null>(null)
  const again = useRef(false)
  const outgoing = useOutgoingMessages(state)

  const refresh = useCallback(async () => {
    if (inflight.current) {
      again.current = true
      return inflight.current
    }
    inflight.current = (async () => {
      do {
        again.current = false
        try {
          setState(await getJson<TotState>('/api/state'))
          setError(null)
        } catch (e) {
          setError(e instanceof Error ? e.message : 'Tot is not reachable.')
        }
      } while (again.current)
    })().finally(() => {
      inflight.current = null
    })
    return inflight.current
  }, [])

  useEffect(() => {
    void refresh()
    const events = new EventSource('/api/events')
    const onChange = () => void refresh()
    events.addEventListener('change', onChange)
    events.addEventListener('open', () => {
      setLive(true)
      void refresh()
    })
    events.addEventListener('error', () => setLive(false))
    return () => events.close()
  }, [refresh])

  const visible = state && outgoing.messages.length ? { ...state, messages: [...state.messages, ...outgoing.messages] } : state
  return { state: visible, error, live, refresh, sendMessage: outgoing.send, retryMessage: outgoing.retry }
}
