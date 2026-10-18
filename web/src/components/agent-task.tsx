import { ResourceImage } from '@/hooks/use-resource-url'
// Adapted from T3 Code AgentElapsed and ProviderSubagentBar,
// MIT, revision 13aa882c22d584de5388dfce3b3ca413387ba059. See vendor/t3/LICENSE.
import { useLayoutEffect, useRef, useState } from 'react'
import { FolderIcon } from 'lucide-react'
import { terminalStatuses, type Project } from '@/lib/api'
import { cn } from '@/lib/utils'

export function ProjectFavicon({ project, className = 'size-5' }: { project?: Project; className?: string }) {
  const [failed, setFailed] = useState(false)
  return project?.faviconPath && !failed
    ? <ResourceImage src={`/api/project-icon?projectId=${encodeURIComponent(project.id)}`} alt="" className={cn('shrink-0 rounded-sm object-contain', className)} onError={() => setFailed(true)} />
    : <FolderIcon aria-hidden className={cn('shrink-0 text-muted-foreground', className)} />
}

// T3's DOM-only timer keeps second-by-second time out of transcript renders.
export function AgentElapsed({ status, startedAt, completedAt }: { status: string; startedAt?: string | null; completedAt?: string | null }) {
  const label = useRef<HTMLSpanElement>(null)
  const settled = terminalStatuses.has(status)
  useLayoutEffect(() => {
    const update = () => {
      const start = Date.parse(startedAt ?? ''), end = settled ? Date.parse(completedAt ?? '') : Date.now()
      const seconds = Math.max(0, Math.floor((end - start) / 1000))
      if (label.current) label.current.textContent = !Number.isFinite(seconds) ? '' : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s` : `${Math.floor(seconds / 3600)}h ${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}m`
    }
    update()
    if (settled) return
    const timer = setInterval(update, 1000)
    return () => clearInterval(timer)
  }, [startedAt, completedAt, settled])
  return <span ref={label} aria-hidden className="shrink-0 text-xs text-muted-foreground tabular-nums" />
}
