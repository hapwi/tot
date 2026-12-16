import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { nativeOverlayBarrier } from "@/lib/native-overlay-barrier";
import { createOverlayWatcherCount } from "@/lib/overlay-watchers";

import { useDesktop } from "@/state/desktop-store";
import type { PreviewBounds } from "@/lib/workbench-bridge";

/** The shared desktop shell state and its command runner. */
export const useDesktopPreview = useDesktop;

// Tooltips and their positioning wrappers are passive. Giving them the native surface
// replaces a live browser page with a snapshot just by moving over a toolbar button.
const OVERLAYS = [
  "[role=dialog]",
  "[role=alertdialog]",
  "[role=menu]",
  "[role=listbox]",
  "[data-slot=popover-content]",
  "[data-slot=sheet-content]",
  "[data-slot=dialog-content]",
].join(",");

// A closing overlay still covers the page until its exit animation ends and it unmounts; one left
// mounted closed, without an animation, does not.
const overlayPresent = (covers?: (element: Element) => boolean) =>
  Array.from(document.body.querySelectorAll(OVERLAYS)).some(
    (element) =>
      !element.closest(".tot-mini-chat") &&
      (element.getAttribute("data-state") !== "closed" ||
        element.getAnimations().some((animation) => animation.playState === "running")) &&
      (!covers || covers(element)),
  );

// One count for every mounted watcher. Cleanup clears the barrier only at zero.
const overlayWatchers = createOverlayWatcherCount(() => nativeOverlayBarrier.setOpen(false));

/**
 * Whether a menu or dialog covers the page. Disabled, it watches nothing and reports false, so a
 * caller that only needs the answer sometimes does not re-render each time a dialog opens.
 */
export function useOverlayOpen(enabled = true, covers?: (element: Element) => boolean) {
  const [open, setOpen] = useState(() => enabled && overlayPresent(covers));

  useEffect(() => {
    if (!enabled) return;
    const release = covers ? undefined : overlayWatchers.start();
    let frame = 0;
    const check = () => {
      frame = 0;
      const next = overlayPresent(covers);
      if (!covers) nativeOverlayBarrier.setOpen(next);
      setOpen(next);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    // Mutation observers run before paint: hide the entire opening overlay immediately.
    const inTimeline = (node: Node) => {
      const element = node instanceof Element ? node : node.parentElement;
      return Boolean(element?.closest("[data-timeline-surface]"));
    };
    const observer = new MutationObserver((records) => {
      if (records.every((record) => inTimeline(record.target))) return;
      if (
        records.some(
          (record) =>
            (record.type === "attributes" &&
              (record.attributeName === "data-state" ||
                (record.target instanceof Element && record.target.matches(OVERLAYS)))) ||
            [...record.addedNodes, ...record.removedNodes].some(
              (node) => node instanceof Element && !inTimeline(node),
            ),
        )
      )
        check();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: covers ? ["data-state", "style"] : ["data-state"],
    });
    document.addEventListener("animationend", schedule, true);
    document.addEventListener("animationcancel", schedule, true);
    if (covers) window.addEventListener("resize", schedule);
    check();
    return () => {
      observer.disconnect();
      document.removeEventListener("animationend", schedule, true);
      document.removeEventListener("animationcancel", schedule, true);
      if (covers) window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
      // This watcher may be the one that opened the barrier, or it may not. Either way the
      // barrier stays up until the last mounted watcher leaves.
      release?.();
    };
  }, [enabled, covers]);

  return enabled && open;
}

function useDocumentHidden() {
  const [hidden, setHidden] = useState(() => document.visibilityState === "hidden");
  useEffect(() => {
    const update = () => setHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return hidden;
}

const NO_BOUNDS = { x: 0, y: 0, width: 0, height: 0 };
const SETTLE_MS = 400;
const PAINT_ONLY =
  /^(opacity|visibility|color|fill|stroke|filter|backdrop-filter|box-shadow|outline.*|background.*|border-.*color|text-decoration.*)$/;

export function usePreviewBounds(
  host: RefObject<HTMLElement | null>,
  tabId: string | null,
  active: boolean,
  {
    layoutRoot,
    toolbar,
    toolbarCoversPage,
  }: {
    layoutRoot: RefObject<HTMLElement | null>;
    toolbar: RefObject<HTMLElement | null> | null;
    toolbarCoversPage: boolean;
  },
) {
  const { bridge } = useDesktop();
  const overlayOpen = useOverlayOpen();
  const intersectsPage = useCallback((element: Element) => {
    // Modal overlays cover the page even when their card is off to the side.
    if (
      element.getAttribute("aria-modal") === "true" ||
      !element.closest(".tot-browser-menu, [data-terminal-popover]")
    )
      return true;
    const page = host.current?.getBoundingClientRect();
    if (!page) return false;
    const chrome = toolbar?.current?.getBoundingClientRect();
    const top = chrome?.height ? Math.max(page.top, chrome.bottom) : page.top;
    // Radix animates the menu inside this wrapper. Use its settled placement.
    const menu = (element.closest("[data-radix-popper-content-wrapper]") ?? element)
      .getBoundingClientRect();
    return menu.left < page.right && menu.right > page.left && menu.top < page.bottom && menu.bottom > top;
  }, [host, toolbar]);
  const overlay = useOverlayOpen(Boolean(bridge && active), intersectsPage);
  const covered = overlay || toolbarCoversPage;
  const documentHidden = useDocumentHidden();
  const shown = active && !documentHidden;
  const sent = useRef(new Map<string, string>());
  const pendingBounds = useRef(new Map<string, Promise<boolean>>());
  const generation = useRef(0);
  const surface = useNativeOverlaySurface(Boolean(bridge && tabId && shown));
  const [frozen, setFrozen] = useState<string | null>(null);
  const coveredReady = useRef(false);

  useEffect(() => {
    if (overlayOpen && (!overlay || coveredReady.current)) surface.current?.ticket()();
  }, [overlayOpen, overlay, surface]);

  // The snapshot decode checks disposed before publishing; cleanup releases this generation.
  // react-doctor-disable-next-line react-doctor/no-set-state-after-await-in-effect
  useEffect(() => {
    if (!bridge || !tabId) return;
    coveredReady.current = false;
    const current = ++generation.current;
    let disposed = false;
    const id = tabId;
    const push = (
      visible: boolean,
      bounds = NO_BOUNDS,
      cornerRadius = 0,
      chrome?: PreviewBounds["toolbar"],
    ) => {
      const key = JSON.stringify([visible, bounds, cornerRadius, chrome]);
      if (sent.current.get(id) === key)
        return pendingBounds.current.get(id) ?? Promise.resolve(false);
      sent.current.set(id, key);
      const pending = bridge
        .setPreviewBounds({
          tabId: id,
          visible,
          bounds,
          cornerRadius,
          ...(chrome ? { toolbar: chrome } : {}),
        })
        .then(
          () => true,
          () => {
            if (sent.current.get(id) === key) sent.current.delete(id);
            return false;
          },
        );
      pendingBounds.current.set(id, pending);
      void pending.finally(() => {
        if (pendingBounds.current.get(id) === pending) pendingBounds.current.delete(id);
      });
      return pending;
    };
    const hide = () => push(false);
    // Electron rounds Mac page edges inward after applying native zoom. Keep
    // fractional CSS coordinates until then so the guest stays inside the clip.
    const coordinate = /mac/i.test(navigator.platform) ? (value: number) => value : Math.round;
    const pageBounds = ({ x, y, width, height }: DOMRectReadOnly) => ({
      x: coordinate(x), y: coordinate(y), width: coordinate(width), height: coordinate(height),
    });
    const release = () => {
      disposed = true;
      // An overlay transition replaces this effect synchronously. Capture before hiding
      // the native guest; a real unmount still releases its surface.
      queueMicrotask(() => {
        if (generation.current === current) hide();
      });
    };
    if (!shown) {
      hide();
      setFrozen(null);
      return;
    }
    if (covered) {
      const capture = async () => {
        const { dataUrl } = await bridge.capturePreview({ tabId: id, display: true });
        const image = new Image();
        image.src = dataUrl;
        await image.decode();
        return dataUrl;
      };
      const el = host.current;
      let pageSize = el ? `${el.offsetWidth}:${el.offsetHeight}` : "";
      let frame = 0;
      let capturing = false;
      const syncCoveredBounds = () => {
        const rect = el?.getBoundingClientRect();
        const chrome = toolbarCoversPage && toolbar?.current?.getBoundingClientRect();
        if (!rect || !chrome) return hide();
        return push(false, pageBounds(rect), 0, {
          inset: 0,
          edge: { x: chrome.x, y: chrome.y, width: chrome.width, height: chrome.height },
        });
      };
      const schedule = () => {
        if (disposed || !coveredReady.current || frame || !el || !toolbarCoversPage) return;
        frame = requestAnimationFrame(async () => {
          frame = 0;
          const size = `${el.offsetWidth}:${el.offsetHeight}`;
          await syncCoveredBounds();
          if (disposed || capturing || pageSize === size) return;
          pageSize = size;
          capturing = true;
          try {
            const dataUrl = await capture();
            if (!disposed && size === `${el.offsetWidth}:${el.offsetHeight}`)
              setFrozen(dataUrl);
          } catch {
            // Keep the last decoded frame until the guest can paint again.
          } finally {
            capturing = false;
            schedule();
          }
        });
      };
      const observer = new ResizeObserver(schedule);
      if (toolbarCoversPage) {
        if (el) observer.observe(el);
        if (layoutRoot.current) observer.observe(layoutRoot.current);
        if (toolbar?.current) observer.observe(toolbar.current);
        window.addEventListener("resize", schedule);
      }
      const cover = async () => {
        if (disposed) return;
        await syncCoveredBounds();
        if (!disposed) {
          coveredReady.current = true;
          surface.current?.ticket()();
          schedule();
        }
      };
      // Paint the decoded replacement before removing the native surface above it.
      void capture()
        .then((dataUrl) => {
          if (disposed) return;
          setFrozen(dataUrl);
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              void cover();
            });
          });
        })
        .catch(() => void cover());
      return () => {
        observer.disconnect();
        window.removeEventListener("resize", schedule);
        if (frame) cancelAnimationFrame(frame);
        release();
      };
    }
    const el = host.current;
    if (!el) {
      hide();
      return;
    }

    const measure = () => {
      const rect = el.getBoundingClientRect();
      const chrome = toolbar?.current?.getBoundingClientRect();
      const bounds = pageBounds(rect);
      if (bounds.width <= 0 || bounds.height <= 0) hide();
      else
        void push(
          true,
          bounds,
          parseFloat(getComputedStyle(el).borderBottomLeftRadius) || 0,
          chrome && {
            inset: chrome.height ? Math.max(0, chrome.bottom - rect.top) : 0,
            edge: { x: chrome.x, y: chrome.y, width: chrome.width, height: chrome.height },
            hideWindowControls: toolbar?.current?.dataset.hideWindowControls === "true",
          },
        ).then((updated) => {
          if (!updated || disposed) return;
          // Keep the captured page behind the guest until its restored surface can paint.
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              if (!disposed) setFrozen(null);
            });
          });
        });
    };
    let frame = 0;
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          measure();
        });
    };

    let settleUntil = 0;
    let settling = 0;
    const settle = () => {
      settling = 0;
      schedule();
      if (performance.now() < settleUntil) settling = requestAnimationFrame(settle);
    };
    // Only motion that can move the page's box; icons, popups, the page box's own contents and
    // paint-only transitions cannot.
    const startSettling = (event: Event) => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        el.contains(target) ||
        target.closest(`svg,[data-radix-popper-content-wrapper],${OVERLAYS}`) ||
        (event instanceof TransitionEvent && PAINT_ONLY.test(event.propertyName))
      )
        return;
      settleUntil = performance.now() + SETTLE_MS;
      if (!settling) settling = requestAnimationFrame(settle);
    };

    const resizeObserver = new ResizeObserver(schedule);
    resizeObserver.observe(el);
    // A fitted page can move when the work area changes size even when the page's size is fixed.
    if (layoutRoot.current) resizeObserver.observe(layoutRoot.current);
    if (toolbar?.current) resizeObserver.observe(toolbar.current);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    document.addEventListener("transitionrun", startSettling, true);
    document.addEventListener("animationstart", startSettling, true);
    schedule();

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, { capture: true });
      document.removeEventListener("transitionrun", startSettling, true);
      document.removeEventListener("animationstart", startSettling, true);
      if (frame) cancelAnimationFrame(frame);
      if (settling) cancelAnimationFrame(settling);
      release();
    };
  }, [bridge, tabId, shown, covered, toolbarCoversPage, host, layoutRoot, surface, toolbar]);
  return frozen;
}

/** Register a visible native layer before an opening overlay needs its acknowledgment. */
export function useNativeOverlaySurface(enabled: boolean) {
  const surface = useRef<ReturnType<typeof nativeOverlayBarrier.register> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const registered = nativeOverlayBarrier.register();
    surface.current = registered;
    return () => {
      registered.dispose();
      if (surface.current === registered) surface.current = null;
    };
  }, [enabled]);
  return surface;
}
