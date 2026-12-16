// Tab strip and resize edge follow T3 Code RightPanelTabs and RightPanelResizeHandle
// (MIT, see vendor/t3/LICENSE), revision 9c161462c94f7d9d6d9169da5c841457cbadf213.
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { probe } from "@/lib/profile-probe";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  LayoutGridIcon,
  Maximize2Icon,
  Minimize2Icon,
  MessageSquareTextIcon,
  PanelLeft,
  XIcon,
} from "@/components/icons";

import {
  activeSurface,
  mountedSurfaces,
  surfaces,
  workbenchMaxWidth,
  workbenchMinWidth,
  type Surface,
  type WorkbenchAction,
  type WorkbenchState,
} from "@/lib/workbench";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useOverlayOpen } from "@/hooks/use-desktop-preview";
import { useLivePageRefresh } from "@/hooks/use-live-pages";
import { useDesktopTab } from "@/state/desktop-store";
import { useSurfaceLabel } from "./surface-label";
import { AddSurfaceMenu } from "./add-surface-menu";
import type { AddContext } from "@/lib/workbench";
import { BrowserToolbarContext, SurfaceActiveContext } from "./surface-active";
import { desktopBridge } from "@/lib/workbench-bridge";
import { macToolbarHoverContains } from "../../../../desktop/browser-toolbar-geometry.ts";
import {
  useWorkbenchShortcut,
  workbenchShortcutAria,
  workbenchShortcutLabel,
} from "@/hooks/use-workbench-shortcut";

const toolbarPreference = "tot:browser-toolbar-hidden";
const inlineToolbar = {
  target: null,
  overlay: null,
  coversPage: false,
  show: () => {},
};

const tabId = (surface: Surface) => `workbench-tab-${surface.id.replace(/[^\w-]/g, "_")}`;

/** One work area beside the conversation: a tab per open surface, one surface shown at a time. */
export const WorkbenchPanel = memo(function WorkbenchPanel({
  state,
  dispatch,
  overlay,
  narrow,
  composerInset,
  composerReserved = false,
  composerHidden,
  onToggleComposer,
  add,
  renderSurface,
  onCloseSurface,
  onReturnToComposer,
  onNavigation,
}: {
  state: WorkbenchState;
  dispatch: Dispatch<WorkbenchAction>;
  /** Covers the conversation (narrow screens, or maximized) instead of sitting beside it. */
  overlay: boolean;
  narrow: boolean;
  composerInset: number;
  /** A native page would paint over a DOM composer, so the surface ends above it instead. */
  composerReserved?: boolean;
  composerHidden: boolean;
  /** Offered only while the panel covers the conversation, where the dock's height can be reclaimed. */
  onToggleComposer?: () => void;
  add: AddContext;
  /** The body of one surface. The panel keeps the shown one and a few recent ones mounted. */
  renderSurface: (surface: Surface) => ReactNode;
  /** Closes a surface, ending anything it owns (a native browser tab). */
  onCloseSurface: (surface: Surface) => void;
  onReturnToComposer: () => void;
  /** Opens the conversations sidebar; offered while the panel covers the chat header's button. */
  onNavigation?: () => void;
}) {
  probe("WorkbenchPanel", "workbench");
  const panel = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [toolbarHidden, setToolbarHidden] = useState(() => {
    try {
      return localStorage.getItem(toolbarPreference) === "true";
    } catch {
      return false;
    }
  });
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const showToolbar = useCallback(() => setRevealed(true), []);
  const pinToolbar = useCallback(() => {
    setRevealed(false);
    setKeyboardFocused(false);
    setToolbarHidden(false);
  }, []);
  const current = activeSurface(state);
  const mac = /mac/i.test(navigator.platform);
  const nativeBrowser =
    add.desktop &&
    current?.kind === "browser" &&
    !current.pending &&
    !current.tabId.startsWith("t3:");
  const browserTabId = current?.kind === "browser" ? current.tabId : null;
  const browserTab = useDesktopTab(browserTabId ?? "");
  useLivePageRefresh(
    state.open && (add.desktop || current?.kind === "browser"),
    current?.kind === "browser" &&
      (current.pending || browserTab?.url === "" || browserTab?.url === "about:blank"),
  );
  const canHideToolbar =
    nativeBrowser && browserTab && browserTab.origin !== "tot" && browserTab.controlledBy !== "tot" &&
    // A private sign-in page must never be captured to show hovering chrome.
    !(mac && browserTab.privateLogin);
  const autoHide = Boolean(state.open && canHideToolbar && toolbarHidden);
  const toggleToolbar = () => {
    if (toolbarHidden) pinToolbar();
    else {
      setRevealed(false);
      setKeyboardFocused(false);
      setToolbarHidden(true);
    }
  };
  useWorkbenchShortcut("toggle-browser-toolbar", Boolean(state.open && canHideToolbar), toggleToolbar);
  useWorkbenchShortcut("toggle-workbench-size", state.open && !narrow, () =>
    dispatch({ type: "maximize", value: !state.maximized }),
  );
  const bridge = desktopBridge();
  const setWorkbenchExpanded = mac ? bridge?.setWorkbenchExpanded : undefined;
  const macExpanded = state.open && overlay && Boolean(setWorkbenchExpanded);
  useLayoutEffect(() => {
    if (!setWorkbenchExpanded) return;
    void setWorkbenchExpanded(macExpanded).catch(() => {});
    if (macExpanded) return () => void setWorkbenchExpanded(false).catch(() => {});
  }, [macExpanded, setWorkbenchExpanded]);
  const floatingToolbar = autoHide && Boolean(bridge?.subscribeBrowserToolbarEdge);
  const coversPage = mac && floatingToolbar && revealed;
  const browserToolbar = useMemo(
    () => ({
      target: toolbarSlot,
      overlay: floatingToolbar ? toolbar : null,
      coversPage,
      show: showToolbar,
    }),
    [toolbarSlot, floatingToolbar, coversPage, showToolbar],
  );
  useEffect(() =>
    bridge?.subscribeWorkbenchShortcut?.((shortcut) => {
      if (autoHide && shortcut === "show-browser-toolbar") pinToolbar();
    }),
  [autoHide, bridge, pinToolbar]);
  useEffect(() => {
    if (!floatingToolbar) return;
    return bridge?.subscribeBrowserToolbarEdge?.((tabId, inside) => {
      if (tabId !== browserTabId) return;
      setHovered(inside);
      if (inside) showToolbar();
    });
  }, [bridge, floatingToolbar, browserTabId, showToolbar]);
  useEffect(() => {
    const element = toolbar.current;
    if (!autoHide || !element) return;
    // The address row is portalled into this element. Native DOM events follow
    // its visible position, including moves from the tabs into that row.
    const enter = () => {
      setHovered(true);
      showToolbar();
    };
    const leave = () => {
      // On Mac, native hit testing can leave the DOM without leaving the toolbar.
      // The shell tracks exits from its full rectangle, including the drag region.
      if (!(mac && floatingToolbar)) setHovered(false);
    };
    const focus = (event: FocusEvent) => {
      const focused =
        event.target instanceof Element && event.target.matches(":focus-visible, input");
      setKeyboardFocused(focused);
      if (focused) showToolbar();
    };
    const blur = (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node) || !element.contains(event.relatedTarget))
        setKeyboardFocused(false);
    };
    element.addEventListener("pointerenter", enter);
    element.addEventListener("pointerleave", leave);
    element.addEventListener("focusin", focus);
    element.addEventListener("focusout", blur);
    return () => {
      element.removeEventListener("pointerenter", enter);
      element.removeEventListener("pointerleave", leave);
      element.removeEventListener("focusin", focus);
      element.removeEventListener("focusout", blur);
    };
  }, [autoHide, floatingToolbar, mac, showToolbar]);
  const trackToolbarPointer = floatingToolbar && (mac || revealed);
  useEffect(() => {
    if (!trackToolbarPointer) return;
    const track = ({ clientX, clientY }: globalThis.PointerEvent) => {
      const rect = toolbar.current?.getBoundingClientRect();
      if (!rect) return;
      const inside = mac
        ? macToolbarHoverContains({ x: clientX, y: clientY }, rect, 0)
        : clientX >= rect.left && clientX < rect.right && clientY >= rect.top && clientY < rect.bottom;
      setHovered(inside);
      if (mac && inside) showToolbar();
    };
    window.addEventListener("pointermove", track, true);
    return () => window.removeEventListener("pointermove", track, true);
  }, [mac, trackToolbarPointer, showToolbar]);
  const overlayOpen = useOverlayOpen(autoHide && revealed);
  useEffect(() => {
    if (!autoHide || !revealed || hovered || keyboardFocused || overlayOpen) return;
    const timer = setTimeout(() => setRevealed(false), 140);
    return () => clearTimeout(timer);
  }, [autoHide, revealed, hovered, keyboardFocused, overlayOpen]);
  useEffect(() => {
    try {
      localStorage.setItem(toolbarPreference, String(toolbarHidden));
    } catch {}
  }, [toolbarHidden]);
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const finishResize = useCallback(() => {
    if (!drag.current) return;
    drag.current = null;
    if (panel.current)
      dispatch({ type: "width", value: panel.current.getBoundingClientRect().width });
  }, [dispatch]);
  useEffect(() => {
    const hidden = () => {
      if (document.hidden) finishResize();
    };
    window.addEventListener("blur", finishResize);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("blur", finishResize);
      document.removeEventListener("visibilitychange", hidden);
      drag.current = null;
    };
  }, [finishResize, state.open, overlay]);
  // Both panes share the row's minimum; a window resize doesn't overwrite the saved width.
  const [rowWidth, setRowWidth] = useState(() => window.innerWidth);
  useLayoutEffect(() => {
    const work = panel.current;
    const row = work?.parentElement;
    if (!state.open || overlay || !work || !row) return;
    const measure = () => {
      const conversation = row.querySelector<HTMLElement>(".tot-conversation-pane");
      setRowWidth(conversation ? conversation.offsetWidth + work.offsetWidth : row.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [overlay, state.open]);
  const maxWidth = workbenchMaxWidth(rowWidth);
  const minWidth = workbenchMinWidth(rowWidth);
  const width = Math.min(maxWidth, Math.max(minWidth, state.width));

  function focusTab(id: string) {
    requestAnimationFrame(() =>
      strip.current?.querySelector<HTMLElement>(`[data-surface-id="${CSS.escape(id)}"]`)?.focus(),
    );
  }

  // WAI-ARIA tabs with automatic activation; Delete closes the focused tab.
  function onTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const list = state.surfaces;
    if (
      event.altKey &&
      event.shiftKey &&
      (event.key === "ArrowRight" || event.key === "ArrowLeft")
    ) {
      event.preventDefault();
      const after = event.key === "ArrowRight";
      const target = list[index + (after ? 1 : -1)];
      if (target) {
        dispatch({ type: "move", id: list[index].id, target: target.id, after });
        focusTab(list[index].id);
      }
      return;
    }
    const target =
      event.key === "ArrowRight"
        ? list[(index + 1) % list.length]
        : event.key === "ArrowLeft"
          ? list[(index - 1 + list.length) % list.length]
          : event.key === "Home"
            ? list[0]
            : event.key === "End"
              ? list.at(-1)
              : null;
    if (target) {
      event.preventDefault();
      dispatch({ type: "activate", id: target.id });
      focusTab(target.id);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      const neighbour = list[index + 1] ?? list[index - 1];
      onCloseSurface(list[index]);
      if (neighbour) focusTab(neighbour.id);
      else onReturnToComposer();
    }
  }

  // Escape leaves the work area for the composer; on an overlay it also uncovers the conversation.
  function onPanelKey(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;
    event.preventDefault();
    if (overlay) dispatch({ type: "hide" });
    onReturnToComposer();
  }

  // The drag writes the width straight to the element and commits once on release.
  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      width: panel.current?.getBoundingClientRect().width ?? state.width,
    };
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current || !panel.current) return;
    if (event.pointerId !== drag.current.pointerId) return;
    if (!(event.buttons & 1) || !event.currentTarget.hasPointerCapture(event.pointerId)) {
      finishResize();
      return;
    }
    const next = Math.min(
      maxWidth,
      Math.max(minWidth, drag.current.width + drag.current.x - event.clientX),
    );
    panel.current.style.setProperty("--workbench-width", `${next}px`);
  }
  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerId === drag.current?.pointerId) finishResize();
  }
  // Double-click (or Enter) splits the row evenly: the conversation takes whatever the work area
  // leaves, so the even width is the average of both cards as they are now.
  function splitEvenly() {
    const conversation = panel.current
      ?.closest(".tot-viewport")
      ?.querySelector<HTMLElement>(".tot-conversation-pane");
    if (!panel.current || !conversation) return;
    const even =
      (panel.current.getBoundingClientRect().width + conversation.getBoundingClientRect().width) /
      2;
    dispatch({ type: "width", value: Math.round(Math.min(maxWidth, even)) });
  }
  function onSeparatorKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      splitEvenly();
      return;
    }
    const step = event.shiftKey ? 96 : 24;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      dispatch({ type: "width", value: Math.min(maxWidth, width + step) });
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      dispatch({ type: "width", value: Math.max(minWidth, width - step) });
    }
  }

  return (
    <aside
      ref={panel}
      id="workbench"
      aria-label="Work area"
      hidden={!state.open || undefined}
      inert={!state.open || undefined}
      data-overlay={overlay || undefined}
      data-mac-workbench-expanded={macExpanded || undefined}
      data-browser-borderless={(floatingToolbar && !mac) || undefined}
      data-composer-floating={(overlay && composerInset > 0 && !composerReserved) || undefined}
      onKeyDown={onPanelKey}
      style={
        {
          "--workbench-width": `${width}px`,
          "--workbench-bottom": `${composerInset}px`,
        } as CSSProperties
      }
      className={cn(
        "tot-workbench flex min-h-0 min-w-0 flex-col",
        overlay ? "absolute inset-0 z-20" : "relative w-(--workbench-width) shrink-0",
      )}
    >
      {!overlay && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize work area"
          aria-valuemin={minWidth}
          aria-valuemax={maxWidth}
          aria-valuenow={width}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onLostPointerCapture={onPointerUp}
          onKeyDown={onSeparatorKey}
          onDoubleClick={splitEvenly}
          title="Drag to resize · Double-click to split evenly"
          // Centered in the 8px gutter between the two cards (1px border + 4px), not on the edge.
          className="group absolute inset-y-0 -left-[11px] z-30 flex w-3 cursor-col-resize touch-none items-center justify-center outline-none select-none"
        >
          {/* A small grip, like shadcn's Resizable handle: quiet until hovered, clear while dragging. */}
          <span
            aria-hidden
            className="pointer-events-none h-8 w-1 origin-center rounded-full bg-border transition-[transform,background-color] duration-150 ease-out group-hover:scale-y-150 group-hover:bg-muted-foreground/50 group-focus-visible:scale-y-150 group-focus-visible:bg-ring group-active:scale-y-150 group-active:bg-muted-foreground/70 motion-reduce:transition-none"
          />
        </div>
      )}
      <div
        data-browser-frame=""
        className={cn(
          "relative flex min-h-0 flex-1 flex-col",
          mac && floatingToolbar && "overflow-clip rounded-(--tot-browser-radius)",
        )}
      >
        <div
          ref={toolbar}
          data-hide-window-controls={
            !setWorkbenchExpanded && floatingToolbar && overlay && !revealed ? "true" : undefined
          }
          className={floatingToolbar ? "absolute inset-x-0 top-0 z-20" : "relative shrink-0"}
        >
          {autoHide && (
            <button
              type="button"
              aria-label="Reveal browser toolbar"
              aria-expanded={revealed}
              aria-controls="workbench-browser-chrome"
              tabIndex={revealed ? -1 : 0}
              className={cn(
                "block h-1.5 w-full rounded-t-(--tot-browser-radius) [-webkit-app-region:no-drag] focus-visible:bg-ring",
                floatingToolbar || revealed ? "absolute inset-x-0 top-0 z-10" : "relative bg-background",
                revealed && "pointer-events-none opacity-0",
              )}
              onPointerEnter={() => {
                setHovered(true);
                showToolbar();
              }}
              onFocus={() => {
                setKeyboardFocused(true);
                showToolbar();
              }}
              onClick={pinToolbar}
            />
          )}
          <div
            id="workbench-browser-chrome"
            hidden={autoHide && !revealed}
            className={cn(
              // The Mac frame owns the mask. Rounding this opaque fill again would
              // let the lighter captured page show through the antialiased edge.
              floatingToolbar && !mac && "rounded-t-(--tot-browser-radius)",
              floatingToolbar && (mac
                ? "bg-background"
                : "bg-[color-mix(in_oklab,var(--background),var(--foreground)_7%)] shadow-[inset_0_-1px_0_var(--border)]"),
            )}
          >
            <div
              data-slot="workbench-header"
              className="flex h-[52px] shrink-0 items-center gap-1 pr-3 pl-1.5 pt-[var(--tot-safe-top)] box-content"
            >
              {/* The 28px tabs share one line with the 28px header controls. */}
              <div className="flex min-w-0 items-center gap-1">
                {overlay && onNavigation && (
                  <Button
                    variant="floating"
                    size="floating"
                    aria-label="Open conversations and activity"
                    title="Open conversations and activity"
                    onClick={onNavigation}
                  >
                    <PanelLeft />
                  </Button>
                )}
                <TabStrip
                  stripRef={strip}
                  surfaces={state.surfaces}
                  activeId={state.activeId}
                  onActivate={(id) => dispatch({ type: "activate", id })}
                  onCloseSurface={onCloseSurface}
                  onTabKey={onTabKey}
                  onMove={(id, target, after) => dispatch({ type: "move", id, target, after })}
                />
                <AddSurfaceMenu context={add} />
              </div>
              <span className="min-w-0 flex-1" />
              {canHideToolbar && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={toolbarHidden ? "Show browser toolbar" : "Hide browser toolbar"}
                  title={`${toolbarHidden ? "Show" : "Hide"} browser toolbar (${workbenchShortcutLabel("toggle-browser-toolbar")})`}
                  aria-keyshortcuts={workbenchShortcutAria("toggle-browser-toolbar")}
                  onClick={toggleToolbar}
                >
                  {toolbarHidden ? <ChevronDownIcon /> : <ChevronUpIcon />}
                </Button>
              )}
              {/* The same 52px row and 12px end inset as the chat header, so the panel toggle stays put. */}
              <WorkbenchPanelDetails
                sectionState={{
                  overlay,
                  onToggleComposer,
                  composerHidden,
                  narrow,
                  state,
                  dispatch,
                  onReturnToComposer,
                }}
              />
            </div>
            <div ref={setToolbarSlot} />
          </div>
        </div>
        {/* Covering the conversation, surfaces run behind the floating composer and stay visible around
            it; their scrolling panes gain end padding (index.css) so nothing is stranded beneath it. */}
        <div
          className={cn(
            "tot-workbench-content relative min-h-0 min-w-0 flex-1 overflow-hidden",
            (current?.kind === "browser" || current?.kind === "agent") && "p-0",
            floatingToolbar && "rounded-t-(--tot-browser-radius)",
            overlay && composerReserved && composerInset > 0 && "mb-(--workbench-bottom)",
          )}
        >
          {!current && renderSurface(surfaces.launcher())}
          {/* The shown surface and the two most recent stay mounted, hidden; the rest unmount. */}
          {mountedSurfaces(state).map((surface) => {
            const shown = surface.id === current?.id;
            return (
              <div
                key={surface.id}
                id={shown ? "workbench-surface" : undefined}
                role={shown ? "tabpanel" : undefined}
                aria-labelledby={shown ? tabId(surface) : undefined}
                hidden={!shown}
                inert={!shown}
                className="h-full min-h-0 min-w-0 overflow-hidden"
              >
                <SurfaceActiveContext.Provider value={state.open && shown}>
                  <BrowserToolbarContext.Provider
                    value={nativeBrowser && shown ? browserToolbar : inlineToolbar}
                  >
                    {renderSurface(surface)}
                  </BrowserToolbarContext.Provider>
                </SurfaceActiveContext.Provider>
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
});

const WHEEL_LINE_PX = 16;

/**
 * The tabs scroll sideways without a visible scrollbar. A vertical wheel moves them while they
 * overflow. Once they overflow, a fixed slot on each side holds a previous/next control: a control
 * is hidden (the slot stays) when that direction has nothing more, so the viewport never resizes
 * as the scroll position changes.
 */
function TabStrip({
  stripRef,
  surfaces,
  activeId,
  onActivate,
  onCloseSurface,
  onTabKey,
  onMove,
}: {
  stripRef: RefObject<HTMLDivElement | null>;
  surfaces: Surface[];
  activeId: Surface["id"] | null;
  onActivate: (id: Surface["id"]) => void;
  onCloseSurface: (surface: Surface) => void;
  onTabKey: (event: KeyboardEvent<HTMLButtonElement>, index: number) => void;
  onMove: (id: Surface["id"], target: Surface["id"], after: boolean) => void;
}) {
  const [overflowing, setOverflowing] = useState(false);
  const [hidden, setHidden] = useState({ before: false, after: false });
  const lastWidth = useRef(0);
  const dragging = useRef<Surface["id"] | null>(null);
  const [dropEdge, setDropEdge] = useState<{ id: string; after: boolean } | null>(null);

  // Instant and manual: never animates against the wheel, never scrolls anything but the strip.
  const reveal = useCallback(() => {
    const el = stripRef.current;
    const tab = activeId
      ? el
          ?.querySelector<HTMLElement>(`[data-surface-id="${CSS.escape(activeId)}"]`)
          ?.closest<HTMLElement>(".tot-tab")
      : null;
    if (!el || !tab) return;
    const view = el.getBoundingClientRect();
    const box = tab.getBoundingClientRect();
    if (box.left < view.left) el.scrollLeft -= view.left - box.left;
    else if (box.right > view.right) el.scrollLeft += box.right - view.right;
  }, [stripRef, activeId]);

  // Overflow is judged from the content alone, so the reserved slots cannot make it flip back.
  const measure = useCallback(() => {
    const el = stripRef.current;
    if (!el) return;
    const over = el.scrollWidth > el.clientWidth + 1;
    const before = el.scrollLeft > 1;
    const after = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    // This reflects measured DOM overflow after layout/resize, not a copy of props.
    // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
    setOverflowing((previous) => (previous === over ? previous : over));
    // Scroll affordances depend on DOM geometry measured by ResizeObserver.
    // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
    setHidden((previous) =>
      previous.before === before && previous.after === after ? previous : { before, after },
    );
  }, [stripRef]);

  // The viewport or the tabs changed size: re-measure, and keep the selected tab in view if the
  // viewport itself changed (slots appearing, a narrower panel).
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    measure();
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== lastWidth.current) {
        lastWidth.current = el.clientWidth;
        reveal();
      }
      measure();
    });
    observer.observe(el);
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [surfaces, measure, reveal, stripRef]);

  // A vertical wheel scrolls the tabs. Horizontal input, zoom gestures and the ends are left alone.
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 1) return;
      const delta = event.deltaMode === 1 ? event.deltaY * WHEEL_LINE_PX : event.deltaY;
      if ((delta < 0 && el.scrollLeft <= 0) || (delta > 0 && el.scrollLeft >= max - 1)) return;
      event.preventDefault();
      el.scrollLeft += delta;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [stripRef]);

  // The selected tab, including one just opened, is shown at once.
  useEffect(() => {
    reveal();
    measure();
  }, [activeId, surfaces.length, reveal, measure]);

  const scrollBy = (direction: -1 | 1) => {
    const el = stripRef.current;
    if (el) el.scrollLeft += direction * Math.max(96, el.clientWidth * 0.7);
  };
  const slot = (direction: -1 | 1, label: string, icon: ReactNode, available: boolean) => (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      disabled={!available}
      tabIndex={available ? 0 : -1}
      className={cn("shrink-0 text-muted-foreground", !available && "invisible")}
      onClick={() => scrollBy(direction)}
    >
      {icon}
    </Button>
  );

  return (
    <div className="flex min-w-0 items-center gap-0.5">
      {overflowing && slot(-1, "Scroll tabs left", <ChevronLeftIcon />, hidden.before)}
      <div
        ref={stripRef}
        role="tablist"
        aria-label="Open in the work area"
        onScroll={measure}
        className="tot-chrome-well scrollbar-none flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden overscroll-x-contain rounded-xl p-1"
      >
        {surfaces.map((surface, index) => (
          <div
            key={surface.id}
            className={cn(
              "relative max-w-full",
              surface.kind === "browser" ? "min-w-28 shrink" : "min-w-0 shrink-0",
            )}
            onDragOver={(event) => {
              if (!dragging.current || dragging.current === surface.id) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              const track = stripRef.current;
              const viewport = track?.getBoundingClientRect();
              if (track && viewport) {
                if (event.clientX < viewport.left + 24) track.scrollLeft -= 8;
                else if (event.clientX > viewport.right - 24) track.scrollLeft += 8;
              }
              const bounds = event.currentTarget.getBoundingClientRect();
              const after = event.clientX > bounds.left + bounds.width / 2;
              setDropEdge((previous) =>
                previous?.id === surface.id && previous.after === after
                  ? previous
                  : { id: surface.id, after },
              );
            }}
            onDrop={(event) => {
              if (!dragging.current) return;
              event.preventDefault();
              const bounds = event.currentTarget.getBoundingClientRect();
              onMove(dragging.current, surface.id, event.clientX > bounds.left + bounds.width / 2);
              dragging.current = null;
              setDropEdge(null);
            }}
          >
            {dropEdge?.id === surface.id && (
              <span
                aria-hidden
                className={cn(
                  "pointer-events-none absolute inset-y-1 z-10 w-0.5 rounded-full bg-foreground/60",
                  dropEdge.after ? "right-0" : "left-0",
                )}
              />
            )}
            <WorkbenchTab
              surface={surface}
              selected={surface.id === activeId}
              onActivate={() => onActivate(surface.id)}
              onClose={() => onCloseSurface(surface)}
              onKeyDown={(event) => onTabKey(event, index)}
              onDragStart={(event) => {
                dragging.current = surface.id;
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("application/x-tot-workbench-tab", surface.id);
              }}
              onDragEnd={() => {
                dragging.current = null;
                setDropEdge(null);
              }}
            />
          </div>
        ))}
      </div>
      {overflowing && slot(1, "Scroll tabs right", <ChevronRightIcon />, hidden.after)}
    </div>
  );
}

function WorkbenchTab({
  surface,
  selected,
  onActivate,
  onClose,
  onKeyDown,
  onDragStart,
  onDragEnd,
}: {
  surface: Surface;
  selected: boolean;
  onActivate: () => void;
  onClose: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onDragStart: import("react").DragEventHandler<HTMLButtonElement>;
  onDragEnd: () => void;
}) {
  const { label, icon, live, badge, title, agent } = useSurfaceLabel(surface);
  return (
    <div
      className={cn(
        "tot-tab group/tab relative flex h-7 max-w-[min(15rem,100%)] shrink-0 items-center rounded-lg",
        surface.kind === "browser" && "w-48 max-w-full shrink",
        selected && "tot-tab-active",
      )}
    >
      <button
        type="button"
        role="tab"
        id={tabId(surface)}
        data-surface-id={surface.id}
        title={title}
        aria-selected={selected}
        aria-controls="workbench-surface"
        aria-keyshortcuts="Alt+Shift+ArrowLeft Alt+Shift+ArrowRight"
        tabIndex={selected ? 0 : -1}
        onClick={onActivate}
        onKeyDown={onKeyDown}
        draggable
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        className={cn(
          "flex h-full min-w-0 max-w-60 items-center gap-1.5 rounded-[inherit] pr-6 pl-2 text-ui outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset",
          surface.kind === "browser" && "w-full",
        )}
      >
        <span
          aria-hidden
          className="relative flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5"
        >
          {icon}
          {live && (
            <span className="tot-tab-live absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full" />
          )}
        </span>
        <span className="min-w-0 truncate">{label}</span>
        {agent && (
          <Badge
            variant={agent.controlling ? "default" : "outline"}
            className={cn("h-4 max-w-24 rounded px-1.5 py-0 text-ui-2xs", agent.controlling && "bg-blue-600 text-white")}
          >
            <span className="truncate">{agent.name}</span>
            {agent.controlling && <span className="sr-only"> is controlling this tab</span>}
          </Badge>
        )}
        {badge && (
          <span className="max-w-16 shrink truncate text-ui-2xs text-muted-foreground">
            {badge}
          </span>
        )}
        {live && <span className="sr-only">, in progress</span>}
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Close ${label}`}
        onClick={onClose}
        className={cn(
          "absolute right-1 flex size-[18px] items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none group-hover/tab:opacity-100 group-focus-within/tab:opacity-100 hover:bg-accent hover:text-foreground [@media(hover:none)]:opacity-100",
          selected && "opacity-100",
        )}
      >
        <XIcon className="size-3" />
      </button>
    </div>
  );
}

function WorkbenchPanelDetails({
  sectionState,
}: {
  sectionState: {
    overlay: Parameters<typeof WorkbenchPanel>[0]["overlay"];
    onToggleComposer: Parameters<typeof WorkbenchPanel>[0]["onToggleComposer"];
    composerHidden: Parameters<typeof WorkbenchPanel>[0]["composerHidden"];
    narrow: Parameters<typeof WorkbenchPanel>[0]["narrow"];
    state: Parameters<typeof WorkbenchPanel>[0]["state"];
    dispatch: Parameters<typeof WorkbenchPanel>[0]["dispatch"];
    onReturnToComposer: Parameters<typeof WorkbenchPanel>[0]["onReturnToComposer"];
  };
}) {
  const { overlay, onToggleComposer, composerHidden, narrow, state, dispatch, onReturnToComposer } =
    sectionState;
  return (
    <div className="flex items-center gap-1.5">
      {overlay && onToggleComposer && (
        // A DOM tooltip invokes the native-overlay barrier and hides the floating composer.
        // Keep hover help native so only clicking this button changes visibility.
        <Button
          variant="floating"
          size="floating"
          aria-label={composerHidden ? "Show mini chat" : "Hide mini chat"}
          data-mini-chat-toggle=""
          aria-keyshortcuts={
            /Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? "Meta+M" : "Control+M"
          }
          title={`${composerHidden ? "Show" : "Hide"} mini chat (${/Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? "⌘M" : "Ctrl+M"})`}
          aria-controls="tot-composer-dock"
          aria-expanded={!composerHidden}
          onClick={onToggleComposer}
        >
          <MessageSquareTextIcon />
        </Button>
      )}
      {!narrow && (
        <Button
          variant="floating"
          size="floating"
          aria-label={
            state.maximized ? "Restore beside the conversation" : "Expand over the conversation"
          }
          title={`${state.maximized ? "Restore" : "Expand"} work area (${workbenchShortcutLabel("toggle-workbench-size")})`}
          aria-keyshortcuts={workbenchShortcutAria("toggle-workbench-size")}
          aria-pressed={state.maximized}
          onClick={() => dispatch({ type: "maximize", value: !state.maximized })}
        >
          {state.maximized ? <Minimize2Icon /> : <Maximize2Icon />}
        </Button>
      )}
      <Button
        variant="floating"
        size="floating"
        title={`Hide work area (${/mac/i.test(navigator.platform) ? "⌘B" : "Ctrl+B"})`}
        aria-label="Hide work area"
        aria-keyshortcuts="Control+B Meta+B"
        onClick={() => {
          dispatch({ type: "hide" });
          onReturnToComposer();
        }}
      >
        <LayoutGridIcon />
      </Button>
    </div>
  );
}
