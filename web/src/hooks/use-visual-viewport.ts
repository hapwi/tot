import { useEffect } from "react";
import { visualViewportBounds } from "@/lib/visual-viewport";

// iOS Safari keeps the layout viewport full height when the keyboard opens and pans a smaller
// visual viewport over it instead. Sizing the app to the visual viewport keeps the composer
// above the keyboard without scrolling the document or the conversation.
export function useVisualViewport() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const mobile = window.matchMedia("(max-width: 767px), (pointer: coarse)");
    // Safari's page gestures are separate from normal touch scrolling/selection.
    // The viewport meta and touch-action cover browsers that support them.
    const preventPageZoom = (event: Event) => {
      if (mobile.matches && event.cancelable) event.preventDefault();
    };
    let frame = 0;
    const apply = () => {
      // Pinch zoom also shrinks the visual viewport; the layout should stay put while zoomed.
      if (viewport.scale > 1.01) {
        return;
      }
      // clientHeight is the layout viewport. Safari can change innerHeight during
      // keyboard/resume transitions; it is not a second bound on the visual viewport.
      const bounds = visualViewportBounds(root.clientHeight, viewport.height, viewport.offsetTop);
      root.toggleAttribute("data-keyboard", bounds.keyboard);
      // At rest the stylesheet's T3 height applies. Standalone iOS reports a visual
      // viewport that stops short of the screen by the status-bar inset.
      if (!bounds.keyboard) {
        // The resting standalone shell sits in a document taller than the viewport; a scroll left
        // over from the keyboard would carry it off the top.
        if (window.scrollY) window.scrollTo(0, 0);
        root.style.removeProperty("--tot-viewport-height");
        root.style.removeProperty("--tot-viewport-top");
        return;
      }
      root.style.setProperty("--tot-viewport-height", `${bounds.height}px`);
      root.style.setProperty("--tot-viewport-top", `${bounds.top}px`);
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(apply);
    };
    apply();
    viewport.addEventListener("resize", schedule);
    viewport.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("pageshow", schedule);
    window.addEventListener("focus", schedule);
    document.addEventListener("visibilitychange", schedule);
    document.addEventListener("gesturestart", preventPageZoom, { passive: false });
    document.addEventListener("gesturechange", preventPageZoom, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", schedule);
      viewport.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("pageshow", schedule);
      window.removeEventListener("focus", schedule);
      document.removeEventListener("visibilitychange", schedule);
      document.removeEventListener("gesturestart", preventPageZoom);
      document.removeEventListener("gesturechange", preventPageZoom);
      root.style.removeProperty("--tot-viewport-height");
      root.style.removeProperty("--tot-viewport-top");
      root.removeAttribute("data-keyboard");
    };
  }, []);
}
