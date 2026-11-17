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
    const touch = window.matchMedia("(pointer: coarse)");
    const standalone = window.matchMedia("(display-mode: standalone)");
    const webkit = window.CSS?.supports("-webkit-touch-callout", "none");
    // Safari's page gestures are separate from normal touch scrolling/selection.
    // The viewport meta and touch-action cover browsers that support them.
    const preventPageZoom = (event: Event) => {
      if (mobile.matches && event.cancelable) event.preventDefault();
    };
    let keyboardOpen = false;
    let frame = 0;
    let settledFrame = 0;
    const apply = () => {
      // Pinch zoom also shrinks the visual viewport; the layout should stay put while zoomed.
      if (viewport.scale > 1.01) {
        return;
      }
      // clientHeight is the layout viewport. Safari can change innerHeight during
      // keyboard/resume transitions; it is not a second bound on the visual viewport.
      const bounds = visualViewportBounds(root.clientHeight, viewport.height, viewport.offsetTop);
      const focused = document.activeElement;
      const editing =
        focused?.tagName === "TEXTAREA" ||
        focused?.tagName === "INPUT" ||
        (focused instanceof HTMLElement && focused.isContentEditable);
      // Focus can leave the editor before the keyboard animation restores the viewport.
      // Keep its measured bounds until that transition ends, including toolbar focus changes.
      const keyboard = bounds.keyboard && (editing || keyboardOpen);
      keyboardOpen = Boolean(keyboard);
      root.toggleAttribute("data-keyboard", Boolean(keyboard));
      root.toggleAttribute("data-keyboard-accessory", Boolean(keyboard && touch.matches && webkit));
      if (!keyboard) {
        // Clear Safari's leftover document focus scroll when returning to the resting shell.
        if (window.scrollY) window.scrollTo(0, 0);
        // At rest, CSS owns the full standalone document, including the status-bar extent.
        // Do not shrink it to the shorter visual viewport or move the composer above that area.
        root.style.removeProperty("--tot-viewport-height");
        root.style.removeProperty("--tot-viewport-top");
        root.style.removeProperty("--tot-document-top");
        return;
      }
      root.style.setProperty("--tot-viewport-height", `${bounds.height}px`);
      root.style.setProperty("--tot-viewport-top", `${bounds.top}px`);
      // Only WebKit standalone uses an absolute shell. Portalled fixed dialogs still need
      // layout coordinates, so keep their offset separate from the document position.
      if (standalone.matches && webkit) {
        root.style.setProperty("--tot-document-top", `${window.scrollY + bounds.top}px`);
      }
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(settledFrame);
      frame = requestAnimationFrame(() => {
        apply();
        // iOS standalone can publish offsetTop one frame after its resize event, without another
        // event. Re-read once after layout settles; never poll or move the focused composer node.
        settledFrame = requestAnimationFrame(apply);
      });
    };
    apply();
    viewport.addEventListener("resize", schedule);
    viewport.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule);
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    window.addEventListener("pageshow", schedule);
    window.addEventListener("focus", schedule);
    document.addEventListener("visibilitychange", schedule);
    document.addEventListener("gesturestart", preventPageZoom, { passive: false });
    document.addEventListener("gesturechange", preventPageZoom, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(settledFrame);
      viewport.removeEventListener("resize", schedule);
      viewport.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
      window.removeEventListener("pageshow", schedule);
      window.removeEventListener("focus", schedule);
      document.removeEventListener("visibilitychange", schedule);
      document.removeEventListener("gesturestart", preventPageZoom);
      document.removeEventListener("gesturechange", preventPageZoom);
      root.style.removeProperty("--tot-viewport-height");
      root.style.removeProperty("--tot-viewport-top");
      root.style.removeProperty("--tot-document-top");
      root.removeAttribute("data-keyboard");
      root.removeAttribute("data-keyboard-accessory");
    };
  }, []);
}
