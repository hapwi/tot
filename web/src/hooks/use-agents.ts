import { useCallback, useEffect, useRef, useState } from 'react'
import { getJson, type AgentsResponse } from '@/lib/api'

/** One supported T3 snapshot feeds both the header and the in-chat running strip. */
export function useAgents(enabled: boolean, refreshKey: string) {
  const [data, setData] = useState<AgentsResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inflight = useRef<Promise<void> | null>(null)
  const again = useRef(false)
  const load = useCallback(async () => {
    if (inflight.current) { again.current = true; return inflight.current }
    inflight.current = (async () => { try {
      do {
        again.current = false
        setData(await getJson<AgentsResponse>('/api/agents')); setError(null)
      } while (again.current)
    }
    catch (e) { setError(e instanceof Error ? e.message : 'T3 agents could not be refreshed.') }
    finally { inflight.current = null }
    })()
    return inflight.current
  }, [])
  useEffect(() => {
    if (!enabled) { setData(null); return }
    void load()
    const refresh = () => { if (!document.hidden) void load() }
    const timer = setInterval(refresh, 5000)
    document.addEventListener('visibilitychange', refresh)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh) }
  }, [enabled, refreshKey, load])
  return { data, error, load }
}
