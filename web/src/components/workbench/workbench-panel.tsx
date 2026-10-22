// Tab strip and resize edge follow T3 Code RightPanelTabs and RightPanelResizeHandle
// (MIT, see vendor/t3/LICENSE), revision 9c161462c94f7d9d6d9169da5c841457cbadf213.
import {
  useRef,
  type CSSProperties,
  type Dispatch,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { probe } from "@/lib/profile-probe";
import {
  Maximize2Icon,
  Minimize2Icon,
  MessageSquareTextIcon,
  PanelRightCloseIcon,
  XIcon,
} from "lucide-react";

import {
  activeSurface,
  mountedSurfaces,
  WIDTH,
  type Surface,
  type WorkbenchAction,
  type WorkbenchState,
} from "@/lib/workbench";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSurfaceLabel } from "./surface-label";
import { AddSurfaceMenu } from "./add-surface-menu";
import type { AddContext } from "@/lib/workbench";
import { SurfaceActiveContext } from "./surface-active";

const tabId = (surface: Surface) => `workbench-tab-${surface.id.replace(/[^\w-]/g, "_")}`;

/** One work area beside the conversation: a tab per open surface, one surface shown at a time. */
export function WorkbenchPanel({
  state,
  dispatch,
  overlay,
  narrow,
  composerInset,
  composerHidden,
  onToggleComposer,
  add,
  renderSurface,
  onCloseSurface,
  onReturnToComposer,
}: {
  state: WorkbenchState;
  dispatch: Dispatch<WorkbenchAction>;
  /** Covers the conversation (narrow screens, or maximized) instead of sitting beside it. */
  overlay: boolean;
  narrow: boolean;
  composerInset: number;
  composerHidden: boolean;
  /** Offered only while the panel covers the conversation, where the dock's height can be reclaimed. */
  onToggleComposer?: () => void;
  add: AddContext;
  /** The body of one surface. The panel keeps the shown one and a few recent ones mounted. */
  renderSurface: (surface: Surface) => ReactNode;
  /** Closes a surface, ending anything it owns (a native browser tab). */
  onCloseSurface: (surface: Surface) => void;
  onReturnToComposer: () => void;
}) {
  probe("WorkbenchPanel", "workbench");
  const panel = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const current = activeSurface(state);
  if (!state.open || !current) return null;

  function focusTab(id: string) {
    requestAnimationFrame(() =>
      strip.current?.querySelector<HTMLElement>(`[data-surface-id="${CSS.escape(id)}"]`)?.focus(),
    );
  }

  // WAI-ARIA tabs with automatic activation; Delete closes the focused tab.
  function onTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const list = state.surfaces;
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
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      x: event.clientX,
      width: panel.current?.getBoundingClientRect().width ?? state.width,
    };
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current || !panel.current) return;
    const next = Math.min(
      WIDTH.max,
      Math.max(WIDTH.min, drag.current.width + drag.current.x - event.clientX),
    );
    panel.current.style.setProperty("--workbench-width", `${next}px`);
  }
  function onPointerUp() {
    if (!drag.current || !panel.current) return;
    drag.current = null;
    dispatch({ type: "width", value: panel.current.getBoundingClientRect().width });
  }
  function onSeparatorKey(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 96 : 24;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      dispatch({ type: "width", value: state.width + step });
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      dispatch({ type: "width", value: state.width - step });
    }
  }

  return (
    <aside
      ref={panel}
      id="workbench"
      aria-label="Work area"
      data-overlay={overlay || undefined}
      onKeyDown={onPanelKey}
      style={
        {
          "--workbench-width": `${state.width}px`,
          "--workbench-bottom": `${composerInset}px`,
        } as CSSProperties
      }
      className={cn(
        "tot-workbench flex min-h-0 min-w-0 flex-col",
        overlay
          ? "absolute inset-x-0 top-0 z-20 bottom-(--workbench-bottom)"
          : "relative w-(--workbench-width) shrink-0 border-l border-border/70",
      )}
    >
      {!overlay && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize work area"
          aria-valuemin={WIDTH.min}
          aria-valuemax={WIDTH.max}
          aria-valuenow={state.width}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onKeyDown={onSeparatorKey}
          className="group absolute inset-y-0 -left-1 z-30 w-2 cursor-col-resize touch-none outline-none select-none"
        >
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors group-hover:bg-border group-focus-visible:bg-ring group-active:bg-primary/60 motion-reduce:transition-none"
          />
        </div>
      )}
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border/70 pr-2 pl-2 pt-[var(--tot-safe-top)] box-content">
        <div
          ref={strip}
          role="tablist"
          aria-label="Open in the work area"
          className="scrollbar-none flex min-w-0 items-center gap-0.5 overflow-x-auto overflow-y-hidden overscroll-x-contain"
        >
          {state.surfaces.map((surface, index) => (
            <WorkbenchTab
              key={surface.id}
              surface={surface}
              selected={surface.id === state.activeId}
              onActivate={() => dispatch({ type: "activate", id: surface.id })}
              onClose={() => onCloseSurface(surface)}
              onKeyDown={(event) => onTabKey(event, index)}
            />
          ))}
        </div>
        <AddSurfaceMenu context={add} />
        <span className="min-w-0 flex-1" />
        {overlay && onToggleComposer && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={composerHidden ? "Show composer" : "Hide composer"}
                aria-controls="tot-composer-dock"
                aria-expanded={!composerHidden}
                onClick={onToggleComposer}
              >
                <MessageSquareTextIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{composerHidden ? "Show composer" : "Hide composer"}</TooltipContent>
          </Tooltip>
        )}
        {!narrow && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={
                  state.maximized
                    ? "Restore beside the conversation"
                    : "Expand over the conversation"
                }
                aria-pressed={state.maximized}
                onClick={() => dispatch({ type: "maximize", value: !state.maximized })}
              >
                {state.maximized ? <Minimize2Icon /> : <Maximize2Icon />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{state.maximized ? "Restore" : "Expand"}</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Hide work area"
              aria-keyshortcuts="Control+J Meta+J"
              onClick={() => {
                dispatch({ type: "hide" });
                onReturnToComposer();
              }}
            >
              <PanelRightCloseIcon />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            Hide work area{" "}
            <kbd className="ml-1 font-sans opacity-70">
              {/mac/i.test(navigator.platform) ? "⌘J" : "Ctrl+J"}
            </kbd>
          </TooltipContent>
        </Tooltip>
      </div>
      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
        {/* The shown surface and the two most recent stay mounted, hidden; the rest unmount. */}
        {mountedSurfaces(state).map((surface) => {
          const shown = surface.id === current.id;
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
              <SurfaceActiveContext.Provider value={shown}>
                {renderSurface(surface)}
              </SurfaceActiveContext.Provider>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

function WorkbenchTab({
  surface,
  selected,
  onActivate,
  onClose,
  onKeyDown,
}: {
  surface: Surface;
  selected: boolean;
  onActivate: () => void;
  onClose: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const { label, icon, live, badge, title } = useSurfaceLabel(surface);
  return (
    <div
      className={cn(
        "tot-tab group/tab relative flex h-8 max-w-[15rem] shrink-0 items-center rounded-lg",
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
        tabIndex={selected ? 0 : -1}
        onClick={onActivate}
        onKeyDown={onKeyDown}
        className="flex h-full min-w-0 items-center gap-1.5 rounded-lg pr-7 pl-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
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
        <span className="truncate">{label}</span>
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
          "absolute right-1 flex size-5 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none group-hover/tab:opacity-100 hover:bg-accent hover:text-foreground [@media(hover:none)]:opacity-100",
          selected && "opacity-100",
        )}
      >
        <XIcon className="size-3" />
      </button>
    </div>
  );
}
