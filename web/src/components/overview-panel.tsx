import { useCallback, useEffect, useEffectEvent, useRef, type RefObject } from 'react'
import { RefreshCwIcon, XIcon } from 'lucide-react'

import { useMediaQuery } from '@/hooks/use-media-query'
import { Overview, type OverviewProps } from '@/components/overview'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'

export type OverviewPanelMode = 'closed' | 'manual' | 'idle'

type OverviewPanelProps = Omit<OverviewProps, 'auto'> & {
  mode: OverviewPanelMode
  triggerRef: RefObject<HTMLButtonElement | null>
  onRefresh: () => void
  onClose: () => void
}

export function OverviewPanel({ mode, triggerRef, onClose, onRefresh, ...overview }: OverviewPanelProps) {
  const sheet = useMediaQuery('(max-width: 1023px)')
  const closeButton = useRef<HTMLButtonElement>(null)
  const open = mode !== 'closed'

  const restoreFocus = useCallback(() => triggerRef.current?.focus({ preventScroll: true }), [triggerRef])
  const close = useCallback(() => {
    onClose()
    if (!sheet) restoreFocus()
  }, [onClose, sheet, restoreFocus])
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
    if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return
    event.preventDefault()
    close()
  })

  useEffect(() => {
    if (!open || sheet) return
    if (mode === 'manual') closeButton.current?.focus({ preventScroll: true })
    document.addEventListener('keydown', onEscape)
    return () => document.removeEventListener('keydown', onEscape)
  }, [mode, open, sheet])

  const content = <>
    <div className="flex shrink-0 items-center gap-2 border-b px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
      {sheet ? <SheetTitle id="overview-title" className="mr-auto">Overview</SheetTitle>
        : <h2 id="overview-title" className="mr-auto text-sm font-semibold">Overview</h2>}
      <Button variant="ghost" size="sm" onClick={onRefresh} disabled={overview.loading}>
        {overview.loading ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
        Refresh
      </Button>
      <Button ref={closeButton} variant="ghost" size="icon-sm" aria-label="Close overview" onClick={close}>
        <XIcon />
      </Button>
    </div>
    <Overview {...overview} auto={mode === 'idle'} />
  </>

  if (sheet) return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) close() }}>
      <SheetContent id="overview-panel" side="right" showCloseButton={false} aria-labelledby="overview-title" aria-describedby={undefined}
        className="gap-0 w-[min(28rem,calc(100%-1rem))]! max-w-none! pb-[var(--tot-safe-bottom,env(safe-area-inset-bottom))]"
        style={{ top: 'var(--tot-viewport-top, 0px)', height: 'var(--tot-viewport-height, 100dvh)', bottom: 'auto' }}
        onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus() }}>
        {content}
      </SheetContent>
    </Sheet>
  )

  return open ? (
    <aside id="overview-panel" aria-labelledby="overview-title"
      className="relative flex min-h-0 w-[clamp(22rem,32vw,28rem)] shrink-0 flex-col border-l bg-background">
      {content}
    </aside>
  ) : null
}
