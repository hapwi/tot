import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactElement, type RefObject } from 'react'
import { ArrowLeftIcon, ArrowRightIcon, CameraIcon, ExternalLinkIcon, GlobeIcon, PlusIcon, RotateCwIcon, XIcon } from 'lucide-react'

import { useDesktopPreview, useOverlayOpen, usePreviewBounds } from '@/hooks/use-desktop-preview'
import type { Project } from '@/lib/api'
import { cn } from '@/lib/utils'
import type { DesktopBridge, DesktopSnapshot, PreviewTab } from '@/lib/workbench-bridge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

type Run = (fn: (bridge: DesktopBridge) => Promise<DesktopSnapshot | void>) => Promise<void>
type NativePreviewProps = { active: boolean; projects: Project[]; defaultProjectId: string | null; onCapture: (file: File) => void }

// Tot's own service origin is refused by the desktop guard, so it is never offered here.
const QUICK_URLS = ['http://localhost:5173', 'http://localhost:3000']
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])$/i

/** Accepts http(s) only. A bare host:port becomes http://; other bare hosts become https:// (loopback stays http://). */
function normalizeUrl(raw: string): { url: string } | { error: string } {
  const text = raw.trim()
  if (!text) return { error: 'Enter a URL.' }
  let candidate = text
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    if (/^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i.test(text)) return { error: 'Only http and https addresses can be opened.' }
    const host = text.split(/[/?#]/, 1)[0]!.replace(/:\d+$/, '')
    candidate = `${/:\d+(?:[/?#]|$)/.test(text) || LOOPBACK.test(host) ? 'http' : 'https'}://${text}`
  }
  try {
    const url = new URL(candidate)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: 'Only http and https addresses can be opened.' }
    return { url: url.href }
  } catch {
    return { error: 'That doesn’t look like a valid address.' }
  }
}

const hostOf = (url: string) => { try { return new URL(url).host } catch { return '' } }
const tabLabel = (tab: PreviewTab) => tab.title.trim() || hostOf(tab.url) || 'New tab'
const isWeb = (url: string) => /^https?:\/\//i.test(url)
const pad = (value: number) => String(value).padStart(2, '0')

function screenshotFile(shot: { dataUrl: string; url: string }) {
  const encoded = shot.dataUrl.slice(shot.dataUrl.indexOf(',') + 1)
  const binary = atob(encoded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  const now = new Date()
  const host = (hostOf(shot.url) || 'page').replace(/[^a-z0-9.-]+/gi, '-')
  return new File([bytes], `preview-${host}-${pad(now.getHours())}${pad(now.getMinutes())}.png`, { type: 'image/png' })
}

function Tip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function UrlForm({ inputRef, initial, placeholder, submitLabel, onSubmit, className, children }: {
  inputRef: RefObject<HTMLInputElement | null>
  initial: string
  placeholder: string
  submitLabel?: string
  onSubmit: (url: string) => void
  className?: string
  children?: React.ReactNode
}) {
  const [draft, setDraft] = useState(initial)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    if (document.activeElement !== inputRef.current) setDraft(initial)
    setProblem(null)
  }, [initial, inputRef])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const result = normalizeUrl(draft)
    if ('error' in result) return setProblem(result.error)
    setProblem(null)
    setDraft(result.url)
    onSubmit(result.url)
  }

  return (
    <form onSubmit={submit} className={cn('flex min-w-0 flex-col gap-1', className)}>
      <div className="flex min-w-0 items-center gap-2">
        <Input
          ref={inputRef}
          value={draft}
          onChange={event => { setDraft(event.target.value); setProblem(null) }}
          onFocus={event => event.currentTarget.select()}
          placeholder={placeholder}
          aria-label="Address"
          aria-invalid={problem ? true : undefined}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          inputMode="url"
          className="h-8 flex-1 font-mono text-xs md:text-xs"
        />
        {submitLabel && <Button type="submit" size="sm" disabled={!draft.trim()}>{submitLabel}</Button>}
        {children}
      </div>
      {problem && <p role="alert" className="px-0.5 text-xs text-destructive">{problem}</p>}
    </form>
  )
}

function OpenForm({ inputRef, project, showNote, onOpen, onCancel }: {
  inputRef: RefObject<HTMLInputElement | null>
  project: Project | null
  showNote: boolean
  onOpen: (url: string) => void
  onCancel?: () => void
}) {
  return (
    <Empty className="border-0">
      <EmptyHeader>
        <EmptyMedia variant="icon"><GlobeIcon /></EmptyMedia>
        <EmptyTitle>Open a local preview</EmptyTitle>
        <EmptyDescription>
          {project ? `Pages you open here are attached to ${project.title}.` : 'Run your dev server, then open its address here.'}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="max-w-sm">
        <UrlForm inputRef={inputRef} initial="" placeholder="localhost:5173" submitLabel="Open" onSubmit={onOpen} className="w-full" />
        <div className="flex flex-wrap justify-center gap-1.5">
          {QUICK_URLS.map(url => (
            <Button key={url} type="button" variant="outline" size="xs" onClick={() => onOpen(url)}>{url.replace('http://', '')}</Button>
          ))}
        </div>
        {onCancel && <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>}
        {showNote && <p className="text-xs text-muted-foreground">Manual preview. Agents can’t control this browser yet.</p>}
      </EmptyContent>
    </Empty>
  )
}

function BrowserFallback() {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <Empty className="border-0">
      <EmptyHeader>
        <EmptyMedia variant="icon"><GlobeIcon /></EmptyMedia>
        <EmptyTitle>Live previews run in the Tot desktop app.</EmptyTitle>
        <EmptyDescription>This browser can’t host a preview frame, but you can open a page in a new tab.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="max-w-sm">
        <UrlForm
          inputRef={inputRef}
          initial=""
          placeholder="localhost:5173"
          submitLabel="Open in browser"
          onSubmit={url => { window.open(url, '_blank', 'noopener') }}
          className="w-full"
        />
      </EmptyContent>
    </Empty>
  )
}

function PreviewTabs({ tabs, activeTabId, composing, run, onNew, onPick }: {
  tabs: PreviewTab[]
  activeTabId: string | null
  composing: boolean
  run: Run
  onNew: () => void
  onPick: () => void
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const focusTab = (id: string) => requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`)?.focus())

  const activate = (id: string) => {
    onPick()
    void run(bridge => bridge.command({ type: 'activate', tabId: id }))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1
    const move = (to: number) => {
      const target = tabs[to]
      if (!target) return
      event.preventDefault()
      focusTab(target.id)
      activate(target.id)
    }
    if (event.key === 'ArrowRight') move(index === last ? 0 : index + 1)
    else if (event.key === 'ArrowLeft') move(index === 0 ? last : index - 1)
    else if (event.key === 'Home') move(0)
    else if (event.key === 'End') move(last)
    else if (event.key === 'Delete') {
      event.preventDefault()
      const neighbor = tabs[index + 1] ?? tabs[index - 1]
      void run(bridge => bridge.command({ type: 'close', tabId: tabs[index]!.id })).then(() => { if (neighbor) focusTab(neighbor.id) })
    }
  }

  return (
    <div className="flex min-w-0 items-center gap-1 px-2 pt-2">
      <div ref={listRef} role="tablist" aria-label="Preview tabs" aria-orientation="horizontal" className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
        {tabs.map((tab, index) => {
          const selected = !composing && tab.id === activeTabId
          const label = tabLabel(tab)
          return (
            <div
              key={tab.id}
              className={cn(
                'group/tab flex h-8 max-w-48 min-w-24 shrink-0 items-center rounded-lg text-sm transition-colors',
                selected ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
              )}
            >
              <button
                type="button"
                role="tab"
                data-tab-id={tab.id}
                aria-selected={selected}
                tabIndex={selected || (composing && index === 0) ? 0 : -1}
                title={tab.url}
                onClick={() => activate(tab.id)}
                onKeyDown={event => onKeyDown(event, index)}
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-lg pr-0.5 pl-2.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {tab.loading && <Spinner className="size-3 shrink-0 motion-reduce:animate-none" />}
                <span className="truncate">{label}</span>
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                tabIndex={-1}
                aria-label={`Close ${label}`}
                className="mr-1 shrink-0"
                onClick={() => void run(bridge => bridge.command({ type: 'close', tabId: tab.id }))}
              >
                <XIcon />
              </Button>
            </div>
          )
        })}
      </div>
      <Tip label="New preview">
        <Button type="button" variant="ghost" size="icon-sm" aria-label="New preview tab" onClick={onNew} className="shrink-0">
          <PlusIcon />
        </Button>
      </Tip>
    </div>
  )
}

function Workspace({ bridge, snapshot, error, run, active, projects, defaultProjectId, onCapture }: NativePreviewProps & {
  bridge: DesktopBridge
  snapshot: DesktopSnapshot
  error: string | null
  run: Run
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const urlRef = useRef<HTMLInputElement>(null)
  const [composing, setComposing] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const overlay = useOverlayOpen()

  const { tabs, activeTabId } = snapshot
  const tab = tabs.find(candidate => candidate.id === activeTabId) ?? null
  const empty = tabs.length === 0
  const showForm = empty || composing || !tab
  const project = projects.find(candidate => candidate.id === defaultProjectId) ?? null

  usePreviewBounds(hostRef, showForm ? null : tab?.id ?? null, active, bridge)

  useEffect(() => {
    if (!active) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'l') return
      event.preventDefault()
      urlRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])

  const open = (url: string) => {
    setComposing(false)
    void run(b => b.createPreview({ url, projectId: defaultProjectId }))
  }
  const reload = () => { if (tab) void run(b => b.command({ type: 'reload', tabId: tab.id })) }
  const capture = async () => {
    if (!tab) return
    setCapturing(true)
    await run(async b => { onCapture(screenshotFile(await b.capturePreview({ tabId: tab.id }))) })
    setCapturing(false)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'r' && tab && !showForm) {
      event.preventDefault()
      reload()
    }
  }

  const tabProject = tab?.projectId ? projects.find(candidate => candidate.id === tab.projectId) : null
  const paused = !active || overlay

  return (
    <div onKeyDown={onKeyDown} className="flex h-full min-h-0 min-w-0 flex-col">
      {!empty && <PreviewTabs tabs={tabs} activeTabId={activeTabId} composing={composing} run={run} onNew={() => setComposing(true)} onPick={() => setComposing(false)} />}
      {tab && !showForm && (
        <div className="flex min-w-0 flex-col gap-1 px-2 pt-2">
          <div className="flex min-w-0 items-start gap-1">
            <Tip label="Back">
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Back" disabled={!tab.canGoBack} onClick={() => void run(b => b.command({ type: 'back', tabId: tab.id }))}><ArrowLeftIcon /></Button>
            </Tip>
            <Tip label="Forward">
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Forward" disabled={!tab.canGoForward} onClick={() => void run(b => b.command({ type: 'forward', tabId: tab.id }))}><ArrowRightIcon /></Button>
            </Tip>
            <Tip label="Reload">
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Reload" disabled={tab.loading} onClick={reload}><RotateCwIcon /></Button>
            </Tip>
            <UrlForm
              inputRef={urlRef}
              initial={tab.url}
              placeholder="Enter an address"
              onSubmit={url => void run(b => b.command({ type: 'navigate', tabId: tab.id, url }))}
              className="flex-1"
            >
              <Tip label="Attach screenshot to message">
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Attach screenshot to message" disabled={capturing || !!tab.error} onClick={() => void capture()}><CameraIcon /></Button>
              </Tip>
              <Tip label="Open externally">
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Open externally" disabled={!isWeb(tab.url)} onClick={() => void run(b => b.openExternal({ url: tab.url }))}><ExternalLinkIcon /></Button>
              </Tip>
            </UrlForm>
          </div>
          {error && <p role="alert" className="px-1 text-xs text-destructive">{error}</p>}
        </div>
      )}
      {showForm ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {error && <p role="alert" className="px-3 pt-2 text-xs text-destructive">{error}</p>}
          <OpenForm
            inputRef={urlRef}
            project={project}
            showNote={empty}
            onOpen={open}
            onCancel={empty ? undefined : () => setComposing(false)}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 p-2">
          <div ref={hostRef} data-preview-host className="relative h-full min-h-0 overflow-hidden rounded-lg bg-muted/30">
            {tab && (tab.error || tab.loading || paused) && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
                {tab.error ? (
                  <>
                    <p role="status" className="max-w-sm text-balance text-foreground">{tab.error}</p>
                    <Button type="button" variant="outline" size="sm" onClick={reload}><RotateCwIcon data-icon="inline-start" />Reload</Button>
                  </>
                ) : tab.loading ? (
                  <><Spinner className="motion-reduce:animate-none" /><span>Loading {hostOf(tab.url) || 'page'}</span></>
                ) : (
                  <span>{tabProject ? `${tabLabel(tab)} · ${tabProject.title}` : tabLabel(tab)}</span>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function NativePreview(props: NativePreviewProps): React.JSX.Element {
  const { bridge, snapshot, error, run } = useDesktopPreview()
  if (!bridge) return <BrowserFallback />
  if (!snapshot) {
    return (
      <div className="flex h-full flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
        {error ? <p role="alert" className="text-destructive">{error}</p> : <Spinner className="motion-reduce:animate-none" />}
      </div>
    )
  }
  return <Workspace {...props} bridge={bridge} snapshot={snapshot} error={error} run={run} />
}
