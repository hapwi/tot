import { useMemo, type KeyboardEvent } from 'react'
import { ArrowLeft, ChevronRight, File, Folder } from 'lucide-react'
import { cn } from 'cn'
import type { Project } from '@/lib/api'
import type { ProjectEntry, ProjectFile, ProjectFiles } from '@/lib/workbench-bridge'
import { ResourceImage } from '@/hooks/use-resource-url'
import { Button } from '@/components/ui/button'
import { formatBytes, languageForPath, LoadError, Loading, Notice, ReferenceButton, RovingList, SourceView, useWorkbenchJson } from './code-view'

const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60'

const parentOf = (path: string) => path.split('/').slice(0, -1).join('/')
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

function Breadcrumb({ project, path, file, onNavigate }: {
  project: Project
  path: string
  file: string | null
  onNavigate: (next: { path: string; file: string | null }) => void
}) {
  const segments = path ? path.split('/') : []
  const crumbs = [
    { label: project.title, path: '' },
    ...segments.map((label, index) => ({ label, path: segments.slice(0, index + 1).join('/') })),
  ]
  const last = file === null ? crumbs.length - 1 : -1
  return (
    <nav aria-label="Path" className="shrink-0 border-b border-border">
      <ol className="flex h-10 items-center gap-0.5 overflow-x-auto px-2 text-[13px] whitespace-nowrap">
        {crumbs.map((crumb, index) => (
          <li key={crumb.path} className="flex items-center gap-0.5">
            {index > 0 ? <ChevronRight aria-hidden className="size-3 text-muted-foreground" /> : null}
            {index === last
              ? <span aria-current="page" className="px-1.5 font-medium">{crumb.label}</span>
              : <button type="button" className={cn('h-7 rounded-lg px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground', focusRing)} onClick={() => onNavigate({ path: crumb.path, file: null })}>{crumb.label}</button>}
          </li>
        ))}
        {file !== null ? (
          <li className="flex items-center gap-0.5">
            <ChevronRight aria-hidden className="size-3 text-muted-foreground" />
            <span aria-current="page" className="px-1.5 font-medium">{baseName(file)}</span>
          </li>
        ) : null}
      </ol>
    </nav>
  )
}

function Listing({ project, path, onNavigate, listing }: {
  project: Project
  path: string
  onNavigate: (next: { path: string; file: string | null }) => void
  listing: ProjectFiles
}) {
  const entries = useMemo(
    () => [...listing.entries].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1)),
    [listing.entries],
  )
  if (!entries.length) return <Notice>{path ? 'This folder is empty.' : `${project.title} has no files here.`}</Notice>
  return (
    <>
      <RovingList
        key={path}
        items={entries}
        label={path || project.title}
        itemKey={(entry: ProjectEntry) => entry.path}
        onParent={path ? () => onNavigate({ path: parentOf(path), file: null }) : undefined}
        renderItem={(entry, row) => (
          <button
            type="button"
            {...row}
            className={cn('flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-accent', focusRing)}
            onClick={() => onNavigate(entry.kind === 'directory' ? { path: entry.path, file: null } : { path, file: entry.path })}
          >
            {entry.kind === 'directory'
              ? <Folder aria-hidden className="size-4 shrink-0 text-primary" />
              : <File aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
            <span className="min-w-0 truncate">{entry.name}</span>
          </button>
        )}
      />
      {listing.truncated ? <Notice>This folder is large, so only part of it is listed.</Notice> : null}
    </>
  )
}

function Preview({ project, file, data }: { project: Project; file: string; data: ProjectFile }) {
  const name = baseName(file)
  if (data.kind === 'text') {
    return (
      <>
        {data.truncated ? <Notice>This file is large, so only the beginning is shown.</Notice> : null}
        {data.text ? <SourceView text={data.text} language={languageForPath(file)} label={`Source of ${name}`} /> : <Notice>This file is empty.</Notice>}
      </>
    )
  }
  if (data.kind === 'image') {
    const src = data.url ?? `/api/workbench/content?projectId=${encodeURIComponent(project.id)}&path=${encodeURIComponent(file)}`
    return (
      <div className="min-h-0 flex-1 overflow-auto p-3">
        <ResourceImage src={src} alt={name} className="mx-auto max-h-[70vh] max-w-full object-contain" />
      </div>
    )
  }
  return <Notice>{name} cannot be previewed{data.mimeType ? ` (${data.mimeType})` : ''}. It is {formatBytes(data.sizeBytes)}.</Notice>
}

export function ProjectFilesView({ project, path, file, onNavigate, onReference }: {
  project: Project
  path: string
  file: string | null
  onNavigate: (next: { path: string; file: string | null }) => void
  onReference: (text: string) => void
}) {
  const query = `projectId=${encodeURIComponent(project.id)}`
  const listing = useWorkbenchJson<ProjectFiles>(file === null ? `/api/workbench/files?${query}&path=${encodeURIComponent(path)}` : null)
  const preview = useWorkbenchJson<ProjectFile>(file !== null ? `/api/workbench/file?${query}&path=${encodeURIComponent(file)}` : null)
  const back = () => onNavigate({ path, file: null })

  const onPreviewKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey && event.key === 'ArrowUp') { event.preventDefault(); back() }
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col text-[13px]">
      <Breadcrumb project={project} path={path} file={file} onNavigate={onNavigate} />
      {file === null ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {listing.error !== undefined ? <LoadError message={listing.error} onRetry={listing.reload} />
            : listing.data ? <Listing project={project} path={path} onNavigate={onNavigate} listing={listing.data} />
            : <Loading />}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onPreviewKeyDown}>
          <div className="flex h-10 shrink-0 items-center gap-2 px-2">
            <Button variant="ghost" size="sm" className={cn('text-[13px]', focusRing)} onClick={back}>
              <ArrowLeft data-icon="inline-start" />
              Back to folder
            </Button>
            {preview.data ? <span className="min-w-0 truncate text-muted-foreground">{formatBytes(preview.data.sizeBytes)}</span> : null}
            <span className="ml-auto" />
            <ReferenceButton onClick={() => onReference(`\`${file}\` in ${project.title}`)} />
          </div>
          {preview.error !== undefined ? <LoadError message={preview.error} onRetry={preview.reload} />
            : preview.data ? <Preview project={project} file={file} data={preview.data} />
            : <Loading />}
        </div>
      )}
    </div>
  )
}
