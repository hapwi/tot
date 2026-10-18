import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { MessageSquarePlus } from 'lucide-react'
import { cn } from 'cn'
import { getJson } from '@/lib/api'
import { useHighlightedCode } from '@/hooks/use-highlighted-code'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'

/** Most lines either renderer draws; the rest is summarized in a note. */
export const MAX_LINES = 4000

const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

const languages: Record<string, string> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  json: 'json', jsonc: 'json', css: 'css', html: 'html', htm: 'html',
  md: 'markdown', markdown: 'markdown', py: 'python', sh: 'bash', bash: 'bash', zsh: 'bash',
  yml: 'yaml', yaml: 'yaml', sql: 'sql', diff: 'diff', patch: 'diff',
}

/** The Shiki language for a path, or plain text when the extension is unknown. */
export function languageForPath(path: string) {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? languages[name.slice(dot + 1).toLowerCase()] ?? 'text' : 'text'
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1 }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

/** Fetches JSON, ignoring any response that is not for the latest url. */
export function useWorkbenchJson<T>(url: string | null) {
  const [reloads, setReloads] = useState(0)
  const [state, setState] = useState<{ key: string; data?: T; error?: string } | null>(null)
  const key = url === null ? null : `${reloads}:${url}`
  useEffect(() => {
    if (url === null || key === null) return
    let stale = false
    getJson<T>(url)
      .then((data) => { if (!stale) setState({ key, data }) })
      .catch((error: unknown) => { if (!stale) setState({ key, error: error instanceof Error ? error.message : 'The request failed.' }) })
    return () => { stale = true }
  }, [url, key])
  const current = key !== null && state?.key === key ? state : null
  return {
    data: current?.data,
    error: current?.error,
    loading: key !== null && !current,
    reload: () => setReloads((count) => count + 1),
  }
}

export function Loading() {
  return (
    <div className="flex items-center gap-2 px-3 py-3 text-[13px] text-muted-foreground">
      <Spinner className="size-3.5 motion-reduce:animate-none" />
      Loading…
    </div>
  )
}

export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-3 text-[13px]">
      <span className="min-w-0 text-destructive">{message}</span>
      <Button variant="ghost" size="sm" className={cn('text-[13px]', focusRing)} onClick={onRetry}>Retry</Button>
    </div>
  )
}

export function Notice({ children }: { children: ReactNode }) {
  return <p className="px-3 py-1.5 text-[13px] text-muted-foreground">{children}</p>
}

export function ReferenceButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" className={cn('text-[13px]', focusRing)} onClick={onClick}>
      <MessageSquarePlus data-icon="inline-start" />
      Reference in message
    </Button>
  )
}

type RowProps = { tabIndex: 0 | -1; onFocus: () => void; 'data-roving': '' }

/** A plain list whose rows are buttons with one tab stop and arrow-key movement. */
export function RovingList<T>({ items, label, itemKey, renderItem, onParent }: {
  items: readonly T[]
  label: string
  itemKey: (item: T) => string
  renderItem: (item: T, row: RowProps) => ReactNode
  onParent?: () => void
}) {
  const listRef = useRef<HTMLUListElement>(null)
  const [active, setActive] = useState(0)
  const current = Math.min(active, items.length - 1)

  useEffect(() => {
    // Opening a folder unmounts the focused row; hand focus to the new list.
    if (document.activeElement === document.body) listRef.current?.querySelector<HTMLElement>('[data-roving]')?.focus()
  }, [])

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return
    if (onParent && (event.key === 'Backspace' || (event.altKey && event.key === 'ArrowUp'))) {
      event.preventDefault()
      onParent()
      return
    }
    if (event.altKey) return
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-roving]') ?? [])
    const index = rows.findIndex((row) => row === document.activeElement)
    if (index < 0) return
    const target = event.key === 'ArrowDown' ? index + 1
      : event.key === 'ArrowUp' ? index - 1
      : event.key === 'Home' ? 0
      : event.key === 'End' ? rows.length - 1
      : null
    if (target === null) return
    event.preventDefault()
    rows[Math.max(0, Math.min(rows.length - 1, target))]?.focus()
  }

  return (
    <ul ref={listRef} aria-label={label} className="flex flex-col gap-px p-1.5" onKeyDown={onKeyDown}>
      {items.map((item, index) => (
        <li key={itemKey(item)}>
          {renderItem(item, { tabIndex: index === current ? 0 : -1, onFocus: () => setActive(index), 'data-roving': '' })}
        </li>
      ))}
    </ul>
  )
}

const codeScroller = 'min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain bg-background py-2 font-mono text-[12px] leading-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60'

/** Keeps the first MAX_LINES lines without splitting the whole text. */
function capLines(text: string) {
  let end = -1
  for (let count = 0; count < MAX_LINES; count += 1) {
    end = text.indexOf('\n', end + 1)
    if (end === -1) return { shown: text, truncated: false }
  }
  return end + 1 < text.length ? { shown: text.slice(0, end), truncated: true } : { shown: text, truncated: false }
}

/** Read-only highlighted source with line numbers. */
export function SourceView({ text, language, label }: { text: string; language: string; label: string }) {
  const { shown, truncated } = useMemo(() => capLines(text), [text])
  const lines = useHighlightedCode(shown, language)
  const width = `${String(lines.length).length + 2}ch`
  return (
    <>
      <div role="region" aria-label={label} tabIndex={0} className={codeScroller}>
        <div className="w-max min-w-full">
          {lines.map((line, index) => (
            <div key={index} className="flex min-h-5">
              <span aria-hidden className="sticky left-0 shrink-0 select-none bg-background pr-3 text-right tabular-nums text-muted-foreground/70" style={{ minWidth: width }}>{index + 1}</span>
              <span className="whitespace-pre pr-4">{line}</span>
            </div>
          ))}
        </div>
      </div>
      {truncated ? <Notice>Showing the first {MAX_LINES.toLocaleString()} lines.</Notice> : null}
    </>
  )
}

type DiffRow = { kind: 'hunk' | 'add' | 'del' | 'ctx' | 'note'; text: string; oldNo?: number; newNo?: number }

const hunkHeader = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

function parseDiff(diff: string) {
  const lines = diff.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  const rows: DiffRow[] = []
  const preamble: string[] = []
  let inHunk = false
  let oldNo = 0
  let newNo = 0
  let truncated = false
  for (const line of lines) {
    if (rows.length >= MAX_LINES) { truncated = true; break }
    const header = hunkHeader.exec(line)
    if (header) {
      oldNo = Number(header[1]); newNo = Number(header[2]); inHunk = true
      rows.push({ kind: 'hunk', text: line })
    } else if (line.startsWith('diff --git ')) {
      inHunk = false
      preamble.push(line)
    } else if (!inHunk) {
      preamble.push(line)
    } else if (line.startsWith('+')) {
      rows.push({ kind: 'add', text: line.slice(1), newNo }); newNo += 1
    } else if (line.startsWith('-')) {
      rows.push({ kind: 'del', text: line.slice(1), oldNo }); oldNo += 1
    } else if (line.startsWith('\\')) {
      rows.push({ kind: 'note', text: line.slice(1).trim() })
    } else {
      rows.push({ kind: 'ctx', text: line.slice(1), oldNo, newNo }); oldNo += 1; newNo += 1
    }
  }
  return { rows, preamble, truncated }
}

const rowTint = { add: 'bg-emerald-500/10', del: 'bg-destructive/10', hunk: 'bg-muted/60', ctx: '', note: '' } as const
const signTint = { add: 'text-emerald-600 dark:text-emerald-400', del: 'text-destructive', hunk: '', ctx: '', note: '' } as const

/** A unified diff with hunk headers and old/new line numbers parsed from them. */
export function DiffView({ diff, label }: { diff: string; label: string }) {
  const { rows, preamble, truncated } = useMemo(() => parseDiff(diff), [diff])
  if (!rows.length) {
    return preamble.length
      ? <pre className="overflow-auto px-3 py-2 font-mono text-[12px] leading-5 whitespace-pre text-muted-foreground">{preamble.join('\n')}</pre>
      : <Notice>This file has no textual changes.</Notice>
  }
  const digits = Math.max(2, ...rows.map((row) => String(Math.max(row.oldNo ?? 0, row.newNo ?? 0)).length))
  const numberWidth = `${digits}ch`
  return (
    <>
      <div role="region" aria-label={label} tabIndex={0} className={codeScroller}>
        <div className="w-max min-w-full">
          {rows.map((row, index) => (
            <div key={index} className={cn('flex min-h-5', rowTint[row.kind])}>
              <span aria-hidden className="sticky left-0 shrink-0 select-none bg-background">
                <span className={cn('flex h-full gap-2 pr-1 pl-2 tabular-nums text-muted-foreground/70', rowTint[row.kind])}>
                  <span className="text-right" style={{ minWidth: numberWidth }}>{row.oldNo ?? ''}</span>
                  <span className="text-right" style={{ minWidth: numberWidth }}>{row.newNo ?? ''}</span>
                  <span className={cn('w-2 text-center', signTint[row.kind])}>{row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ''}</span>
                </span>
              </span>
              <span className={cn('whitespace-pre pr-4 pl-2', (row.kind === 'hunk' || row.kind === 'note') && 'text-muted-foreground')}>{row.text}</span>
            </div>
          ))}
        </div>
      </div>
      {truncated ? <Notice>Showing the first {MAX_LINES.toLocaleString()} lines of the diff.</Notice> : null}
    </>
  )
}
