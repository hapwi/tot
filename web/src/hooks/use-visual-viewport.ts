import { useEffect } from 'react'
import { visualViewportBounds } from '@/lib/visual-viewport'

// iOS Safari keeps the layout viewport full height when the keyboard opens and pans a smaller
// visual viewport over it instead. Sizing the app to the visual viewport keeps the composer
// above the keyboard without scrolling the document or the conversation.
export function useVisualViewport() {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const root = document.documentElement
    const mobile = window.matchMedia('(max-width: 767px), (pointer: coarse)')
    // Safari's page gestures are separate from normal touch scrolling/selection.
    // The viewport meta and touch-action cover browsers that support them.
    const preventPageZoom = (event: Event) => { if (mobile.matches && event.cancelable) event.preventDefault() }
    let frame = 0
    const apply = () => {
      // Pinch zoom also shrinks the visual viewport; the layout should stay put while zoomed.
      if (viewport.scale > 1.01) {
        return
      }
      // A restored height and retained pan offset must share one viewport
      // bound, including when standalone mode restores the keyboard.
      const bounds = visualViewportBounds(window.innerHeight, viewport.height, viewport.offsetTop)
      root.style.setProperty('--tot-viewport-height', `${bounds.height}px`)
      root.style.setProperty('--tot-viewport-top', `${bounds.top}px`)
      root.toggleAttribute('data-keyboard', bounds.keyboard)
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(apply)
    }
    apply()
    viewport.addEventListener('resize', schedule)
    viewport.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    window.addEventListener('pageshow', schedule)
    document.addEventListener('gesturestart', preventPageZoom, { passive: false })
    document.addEventListener('gesturechange', preventPageZoom, { passive: false })
    return () => {
      cancelAnimationFrame(frame)
      viewport.removeEventListener('resize', schedule)
      viewport.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('pageshow', schedule)
      document.removeEventListener('gesturestart', preventPageZoom)
      document.removeEventListener('gesturechange', preventPageZoom)
      root.style.removeProperty('--tot-viewport-height')
      root.style.removeProperty('--tot-viewport-top')
      root.removeAttribute('data-keyboard')
    }
  }, [])
}
