import { useCallback, useEffect, useRef, useState } from 'react'

import { subscribeChanges } from '@/lib/machines'
import { getJson, type TotState } from '@/lib/api'
import { useOutgoingMessages } from '@/hooks/use-outgoing-messages'

// Read and subscribe through the same selected-machine authorization.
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
    return subscribeChanges(() => void refresh(), setLive)
  }, [refresh])

  const visible = state && outgoing.messages.length ? { ...state, messages: [...state.messages, ...outgoing.messages] } : state
  return { state: visible, error, live, refresh, sendMessage: outgoing.send, retryMessage: outgoing.retry }
}
