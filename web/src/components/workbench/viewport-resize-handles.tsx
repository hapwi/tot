// Pointer capture, centered resize rails and keyboard steps adapted from T3 Code
// BrowserViewportResizeHandles/useBrowserViewportResize (MIT; desktop/T3-LICENSE.txt).
import { useEffect, useEffectEvent, useRef, type CSSProperties, type PointerEvent } from "react";
import type { BrowserViewport } from "../../../../desktop/browser-viewport.ts";
import {
  resizeBrowserViewportFromRail,
  resizeFreeformViewport,
  type ViewportResizeDirection,
} from "../../../../desktop/browser-viewport-resize.ts";

const rails: {
  direction: ViewportResizeDirection;
  label: string;
  style: CSSProperties;
  cursor: string;
}[] = [
  {
    direction: "west",
    label: "left edge",
    style: { right: "100%", top: 0, width: 18, height: "100%" },
    cursor: "ew-resize",
  },
  {
    direction: "east",
    label: "right edge",
    style: { left: "100%", top: 0, width: 18, height: "100%" },
    cursor: "ew-resize",
  },
  {
    direction: "south",
    label: "bottom edge",
    style: { top: "100%", left: 0, height: 18, width: "100%" },
    cursor: "ns-resize",
  },
  {
    direction: "southwest",
    label: "bottom-left corner",
    style: { right: "100%", top: "100%", width: 18, height: 18 },
    cursor: "nesw-resize",
  },
  {
    direction: "southeast",
    label: "bottom-right corner",
    style: { left: "100%", top: "100%", width: 18, height: 18 },
    cursor: "nwse-resize",
  },
];

export function ViewportResizeHandles({
  viewport,
  scale,
  available,
  locked,
  onPreview,
  onChange,
}: {
  viewport: BrowserViewport;
  scale: number;
  available: { width: number; height: number };
  locked: boolean;
  onPreview: (value: BrowserViewport | null) => void;
  onChange: (value: BrowserViewport) => Promise<void>;
}) {
  const drag = useRef<{
    pointerId: number;
    x: number;
    y: number;
    start: BrowserViewport;
    latest: BrowserViewport;
    direction: ViewportResizeDirection;
    scale: number;
    available: typeof available;
  } | null>(null);
  const clearPreview = useEffectEvent(() => onPreview(null));
  useEffect(() => {
    drag.current = null;
    clearPreview();
  }, [viewport.width, viewport.height]);
  const down = (direction: ViewportResizeDirection, event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.stopPropagation();
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      start: viewport,
      latest: viewport,
      direction,
      scale,
      available,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const finish = (event: PointerEvent<HTMLButtonElement>, cancel = false) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (
      cancel ||
      (current.latest.width === current.start.width &&
        current.latest.height === current.start.height)
    ) {
      onPreview(null);
      return;
    }
    // Commit once, as T3 does; dragging paints locally instead of flooding the native channel.
    void onChange(current.latest).finally(() => onPreview(null));
  };
  return rails.map((rail) => (
    <button
      key={rail.direction}
      type="button"
      aria-label={`Resize browser viewport from ${rail.label}`}
      style={{ ...rail.style, cursor: rail.cursor }}
      className="group absolute z-20 flex touch-none items-center justify-center bg-transparent p-0 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onPointerDown={(event) => down(rail.direction, event)}
      onPointerMove={(event) => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        event.preventDefault();
        const next = resizeBrowserViewportFromRail(
          current.start,
          { x: event.clientX - current.x, y: event.clientY - current.y },
          current.available,
          current.scale,
          current.direction,
          locked ? current.start.width / current.start.height : undefined,
        );
        current.latest = next;
        onPreview(next);
      }}
      onPointerUp={(event) => finish(event)}
      onPointerCancel={(event) => finish(event, true)}
      onLostPointerCapture={(event) => finish(event, true)}
      onKeyDown={(event) => {
        const horizontal = rail.direction.includes("east") || rail.direction.includes("west");
        const vertical = rail.direction.includes("south");
        const step = event.shiftKey ? 50 : 10;
        const x =
          horizontal && event.key === "ArrowLeft"
            ? -step
            : horizontal && event.key === "ArrowRight"
              ? step
              : 0;
        const y =
          vertical && event.key === "ArrowUp"
            ? -step
            : vertical && event.key === "ArrowDown"
              ? step
              : 0;
        if (!x && !y) return;
        event.preventDefault();
        event.stopPropagation();
        void onChange(
          resizeFreeformViewport(
            viewport,
            { x, y },
            1,
            rail.direction,
            locked ? viewport.width / viewport.height : undefined,
          ),
        );
      }}
    >
      <span
        aria-hidden
        className={
          rail.direction === "south"
            ? "h-1 w-7 rounded-full bg-current/40"
            : rail.direction === "east" || rail.direction === "west"
              ? "h-7 w-1 rounded-full bg-current/40"
              : "size-2 border-r-2 border-b-2 border-current/50"
        }
      />
    </button>
  ));
}
