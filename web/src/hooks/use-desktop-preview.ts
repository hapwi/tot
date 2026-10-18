import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

import { desktopBridge, type DesktopBridge, type DesktopSnapshot } from '@/lib/workbench-bridge'

const messageOf = (error: unknown) => (error instanceof Error && error.message ? error.message : 'The preview action failed.')

export function useDesktopPreview() {
  const [bridge] = useState<DesktopBridge | null>(desktopBridge)
  const [snapshot, setSnapshot] = useState<DesktopSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!bridge) return
    let live = true
    let pushed = false
    const unsubscribe = bridge.subscribe(next => {
      pushed = true
      if (live) setSnapshot(next)
    })
    bridge.getState().then(
      next => { if (live && !pushed) setSnapshot(next) },
      reason => { if (live) setError(messageOf(reason)) },
    )
    return () => { live = false; unsubscribe() }
  }, [bridge])

  const run = useCallback(async (fn: (bridge: DesktopBridge) => Promise<DesktopSnapshot | void>) => {
    if (!bridge) return
    try {
      const next = await fn(bridge)
      if (next) setSnapshot(next)
      setError(null)
    } catch (reason) {
      setError(messageOf(reason))
    }
  }, [bridge])

  return { bridge, snapshot, error, run }
}

const OVERLAYS = [
  '[role=dialog]',
  '[role=alertdialog]',
  '[role=menu]',
  '[role=listbox]',
  '[data-radix-popper-content-wrapper]:not(:has([role=tooltip]))',
  '[data-slot=sheet-content]',
  '[data-slot=dialog-content]',
].map(selector => `${selector}:not([data-state=closed])`).join(',')

const overlayPresent = () => document.body.querySelector(OVERLAYS) !== null

export function useOverlayOpen() {
  const [open, setOpen] = useState(overlayPresent)

  useEffect(() => {
    let frame = 0
    const check = () => { frame = 0; setOpen(overlayPresent()) }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(check) }
    const observer = new MutationObserver(schedule)
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state'] })
    check()
    return () => { observer.disconnect(); if (frame) cancelAnimationFrame(frame) }
  }, [])

  return open
}

function useDocumentHidden() {
  const [hidden, setHidden] = useState(() => document.visibilityState === 'hidden')
  useEffect(() => {
    const update = () => setHidden(document.visibilityState === 'hidden')
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return hidden
}

const NO_BOUNDS = { x: 0, y: 0, width: 0, height: 0 }
const SETTLE_MS = 400

export function usePreviewBounds(host: RefObject<HTMLElement | null>, tabId: string | null, active: boolean, bridge: DesktopBridge | null) {
  const overlay = useOverlayOpen()
  const documentHidden = useDocumentHidden()
  const shown = active && !overlay && !documentHidden
  const sent = useRef(new Map<string, string>())

  useEffect(() => {
    if (!bridge || !tabId) return
    const id = tabId
    const push = (visible: boolean, bounds = NO_BOUNDS) => {
      const key = `${visible}:${bounds.x}:${bounds.y}:${bounds.width}:${bounds.height}`
      if (sent.current.get(id) === key) return
      sent.current.set(id, key)
      bridge.setPreviewBounds({ tabId: id, visible, bounds }).catch(() => {})
    }
    const hide = () => push(false)
    if (!shown) { hide(); return }
    const el = host.current
    if (!el) { hide(); return }

    const measure = () => {
      const rect = el.getBoundingClientRect()
      const bounds = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
      if (bounds.width <= 0 || bounds.height <= 0) hide()
      else push(true, bounds)
    }
    let frame = 0
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure() }) }

    let settleUntil = 0
    let settling = 0
    const settle = () => {
      settling = 0
      schedule()
      if (performance.now() < settleUntil) settling = requestAnimationFrame(settle)
    }
    const startSettling = () => {
      settleUntil = performance.now() + SETTLE_MS
      if (!settling) settling = requestAnimationFrame(settle)
    }

    const resizeObserver = new ResizeObserver(schedule)
    resizeObserver.observe(el)
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, { capture: true, passive: true })
    document.addEventListener('transitionrun', startSettling, true)
    document.addEventListener('animationstart', startSettling, true)
    schedule()

    return () => {
      resizeObserver.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, { capture: true })
      document.removeEventListener('transitionrun', startSettling, true)
      document.removeEventListener('animationstart', startSettling, true)
      if (frame) cancelAnimationFrame(frame)
      if (settling) cancelAnimationFrame(settling)
      hide()
    }
  }, [bridge, tabId, shown, host])
}
