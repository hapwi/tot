import { useEffect, useRef, useState, type RefObject } from "react";

import { useDesktop } from "@/state/desktop-store";

/** The shared desktop shell state and its command runner. */
export const useDesktopPreview = useDesktop;

const OVERLAYS = [
  "[role=dialog]",
  "[role=alertdialog]",
  "[role=menu]",
  "[role=listbox]",
  "[data-radix-popper-content-wrapper]:not(:has([role=tooltip]))",
  "[data-slot=sheet-content]",
  "[data-slot=dialog-content]",
].join(",");

// A closing overlay still covers the page until its exit animation ends and it unmounts; one left
// mounted closed, without an animation, does not.
const overlayPresent = () =>
  Array.from(document.body.querySelectorAll(OVERLAYS)).some(
    (element) =>
      element.getAttribute("data-state") !== "closed" ||
      element.getAnimations().some((animation) => animation.playState === "running"),
  );

/**
 * Whether a menu or dialog covers the page. Disabled, it watches nothing and reports false, so a
 * caller that only needs the answer sometimes does not re-render each time a dialog opens.
 */
export function useOverlayOpen(enabled = true) {
  const [open, setOpen] = useState(() => enabled && overlayPresent());

  useEffect(() => {
    if (!enabled) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      setOpen(overlayPresent());
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-state"],
    });
    document.addEventListener("animationend", schedule, true);
    document.addEventListener("animationcancel", schedule, true);
    check();
    return () => {
      observer.disconnect();
      document.removeEventListener("animationend", schedule, true);
      document.removeEventListener("animationcancel", schedule, true);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [enabled]);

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
) {
  const { bridge } = useDesktop();
  const overlay = useOverlayOpen();
  const documentHidden = useDocumentHidden();
  const shown = active && !documentHidden;
  const sent = useRef(new Map<string, string>());
  const generation = useRef(0);
  const [frozen, setFrozen] = useState<string | null>(null);

  useEffect(() => {
    if (!bridge || !tabId) return;
    const current = ++generation.current;
    let disposed = false;
    const id = tabId;
    const push = (visible: boolean, bounds = NO_BOUNDS) => {
      const key = `${visible}:${bounds.x}:${bounds.y}:${bounds.width}:${bounds.height}`;
      if (sent.current.get(id) === key) return Promise.resolve(false);
      sent.current.set(id, key);
      return bridge.setPreviewBounds({ tabId: id, visible, bounds }).then(
        () => true,
        () => {
          if (sent.current.get(id) === key) sent.current.delete(id);
          return false;
        },
      );
    };
    const hide = () => push(false);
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
    if (overlay) {
      // Native pages paint above DOM menus. Start the add menu's fade only once the frozen
      // replacement is painted and the guest is hidden, rather than playing it behind the page.
      const menuAnimations = Array.from(
        document.querySelectorAll('[data-tot-workbench-menu][data-state="open"]'),
      )
        .flatMap((menu) => menu.getAnimations())
        .filter(
          (animation) =>
            animation instanceof CSSAnimation &&
            animation.animationName === "tot-workbench-menu-in" &&
            animation.playState === "running",
        );
      for (const animation of menuAnimations) {
        animation.pause();
        animation.currentTime = 0;
      }
      const resumeMenu = () => {
        for (const animation of menuAnimations)
          if (animation.playState === "paused") animation.play();
      };
      const uncover = async () => {
        if (disposed) return;
        await hide();
        if (!disposed) resumeMenu();
      };
      void bridge
        .capturePreview({ tabId: id })
        .then(async ({ dataUrl }) => {
          const image = new Image();
          image.src = dataUrl;
          await image.decode();
          if (disposed) return;
          setFrozen(dataUrl);
          // Paint the decoded replacement before removing the native surface above it.
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              void uncover();
            });
          });
        })
        .catch(() => void uncover());
      return () => {
        resumeMenu();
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
      const bounds = {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
      if (bounds.width <= 0 || bounds.height <= 0) hide();
      else void push(true, bounds).then((updated) => {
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
  }, [bridge, tabId, shown, overlay, host]);
  return frozen;
}
