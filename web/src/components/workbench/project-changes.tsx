import { ArrowLeft, GitBranch, RefreshCw } from 'lucide-react'
import { cn } from 'cn'
import type { Project } from '@/lib/api'
import type { ProjectChanges } from '@/lib/workbench-bridge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { DiffView, LoadError, Loading, Notice, ReferenceButton, RovingList, useWorkbenchJson } from './code-view'

const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60'

const statuses: Record<string, { glyph: string; tone: string }> = {
  modified: { glyph: 'M', tone: 'text-primary' },
  added: { glyph: 'A', tone: 'text-emerald-600 dark:text-emerald-400' },
  deleted: { glyph: 'D', tone: 'text-destructive' },
  renamed: { glyph: 'R', tone: 'text-primary' },
  copied: { glyph: 'C', tone: 'text-primary' },
  untracked: { glyph: 'U', tone: 'text-muted-foreground' },
  conflicted: { glyph: '!', tone: 'text-amber-600 dark:text-amber-400' },
}

function Glyph({ status }: { status: string }) {
  const known = statuses[status]
  return (
    <span className={cn('w-5 shrink-0 text-center text-xs font-medium', known?.tone ?? 'text-muted-foreground')} title={status}>
      <span aria-hidden>{known?.glyph ?? status}</span>
      {known ? <span className="sr-only">{status}</span> : null}
    </span>
  )
}

function PathLabel({ path }: { path: string }) {
  const slash = path.lastIndexOf('/') + 1
  return (
    <span className="min-w-0 truncate">
      <span className="text-muted-foreground">{path.slice(0, slash)}</span>{path.slice(slash)}
    </span>
  )
}

function RefreshButton({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon-sm" className={focusRing} aria-label="Refresh changes" title="Refresh" onClick={onClick}>
      <RefreshCw className={cn(loading && 'animate-spin motion-reduce:animate-none')} />
    </Button>
  )
}

export function ProjectChangesView({ project, file, onSelect, onOpenFile, onReference }: {
  project: Project
  file: string | null
  onSelect: (file: string | null) => void
  onOpenFile: (path: string) => void
  onReference: (text: string) => void
}) {
  const url = `/api/workbench/changes?projectId=${encodeURIComponent(project.id)}`
  const list = useWorkbenchJson<ProjectChanges>(file === null ? url : null)
  const detail = useWorkbenchJson<ProjectChanges>(file !== null ? `${url}&path=${encodeURIComponent(file)}` : null)

  if (file !== null) {
    const status = detail.data?.files.find((entry) => entry.path === file)?.status
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-col text-[13px]">
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2">
          <Button variant="ghost" size="sm" className={cn('text-[13px]', focusRing)} onClick={() => onSelect(null)}>
            <ArrowLeft data-icon="inline-start" />
            All changes
          </Button>
          <span className="ml-auto" />
          <RefreshButton loading={detail.loading} onClick={detail.reload} />
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-0.5 px-2 py-1.5">
          <span className="flex min-w-0 flex-1 basis-40 items-center gap-2 px-1">
            {status ? <Glyph status={status} /> : null}
            <PathLabel path={file} />
          </span>
          <Button variant="ghost" size="sm" className={cn('text-[13px]', focusRing)} disabled={status === 'deleted'} onClick={() => onOpenFile(file)}>Open file</Button>
          <ReferenceButton onClick={() => onReference(`\`${file}\` in ${project.title}`)} />
        </div>
        {detail.error !== undefined ? <LoadError message={detail.error} onRetry={detail.reload} />
          : !detail.data ? <Loading />
          : (
            <>
              {detail.data.truncated ? <Notice>This diff is large, so it is shortened.</Notice> : null}
              {detail.data.diff
                ? <DiffView diff={detail.data.diff} label={`Changes to ${file}`} />
                : <Notice>{status ? 'There is no textual diff for this file.' : 'This file no longer has local changes.'}</Notice>}
            </>
          )}
      </div>
    )
  }

  const data = list.data
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col text-[13px]">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border pr-2 pl-3">
        <GitBranch aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {data ? (
          <>
            <span className="min-w-0 truncate font-medium">{data.branch || 'This checkout'}</span>
            <span className="shrink-0 text-muted-foreground">{data.files.length} {data.files.length === 1 ? 'file' : 'files'}</span>
          </>
        ) : <span className="text-muted-foreground">Changes</span>}
        <span className="ml-auto" />
        <RefreshButton loading={list.loading} onClick={list.reload} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {list.error !== undefined ? <LoadError message={list.error} onRetry={list.reload} />
          : !data ? <Loading />
          : !data.files.length ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No local changes</EmptyTitle>
                <EmptyDescription>No local changes on {data.branch || 'this checkout'}.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              <RovingList
                items={data.files}
                label="Changed files"
                itemKey={(entry) => entry.path}
                renderItem={(entry, row) => (
                  <button type="button" {...row} className={cn('flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-accent', focusRing)} onClick={() => onSelect(entry.path)}>
                    <Glyph status={entry.status} />
                    <PathLabel path={entry.path} />
                    {entry.previousPath ? <span className="min-w-0 shrink-[3] truncate text-muted-foreground">from {entry.previousPath}</span> : null}
                  </button>
                )}
              />
              {data.truncated ? <Notice>There are many changes, so only part of the list is shown.</Notice> : null}
            </>
          )}
      </div>
    </div>
  )
}
