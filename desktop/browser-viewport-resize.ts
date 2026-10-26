// Adapted from T3 Code browserViewportLayout.ts (MIT; desktop/T3-LICENSE.txt).
import { MIN_VIEWPORT, MAX_VIEWPORT, MAX_VIEWPORT_AREA } from "./browser-viewport.ts";
type ViewportSize = { width: number; height: number };
export type ViewportResizeDirection = "north" | "northeast" | "northwest" | "east" | "west" | "south" | "southwest" | "southeast";
const normalizeZoomFactor = (value: number) => Number.isFinite(value) && value > 0 ? value : 1;
const clampViewportDimension = (value: number): number =>
  Math.min(MAX_VIEWPORT, Math.max(MIN_VIEWPORT, value));

const validAspectRatio = (aspectRatio: number | undefined): aspectRatio is number =>
  aspectRatio !== undefined && Number.isFinite(aspectRatio) && aspectRatio > 0;

function resizeAtAspectRatio(
  desired: number,
  aspectRatio: number,
  primaryAxis: "width" | "height",
): ViewportSize {
  if (primaryAxis === "width") {
    const minimum = Math.ceil(
      Math.max(MIN_VIEWPORT, MIN_VIEWPORT * aspectRatio),
    );
    const maximum = Math.floor(
      Math.min(
        MAX_VIEWPORT,
        MAX_VIEWPORT * aspectRatio,
        Math.sqrt(MAX_VIEWPORT_AREA * aspectRatio),
      ),
    );
    let width = Math.min(maximum, Math.max(minimum, Math.round(desired)));
    let height = Math.round(width / aspectRatio);
    while (width * height > MAX_VIEWPORT_AREA && width > minimum) {
      width -= 1;
      height = Math.round(width / aspectRatio);
    }
    return { width, height };
  }

  const minimum = Math.ceil(
    Math.max(MIN_VIEWPORT, MIN_VIEWPORT / aspectRatio),
  );
  const maximum = Math.floor(
    Math.min(
      MAX_VIEWPORT,
      MAX_VIEWPORT / aspectRatio,
      Math.sqrt(MAX_VIEWPORT_AREA / aspectRatio),
    ),
  );
  let height = Math.min(maximum, Math.max(minimum, Math.round(desired)));
  let width = Math.round(height * aspectRatio);
  while (width * height > MAX_VIEWPORT_AREA && height > minimum) {
    height -= 1;
    width = Math.round(height * aspectRatio);
  }
  return { width, height };
}

export function resizeFreeformViewport(
  start: ViewportSize,
  delta: { readonly x: number; readonly y: number },
  zoomFactor = 1,
  direction: ViewportResizeDirection = "southeast",
  aspectRatio?: number,
): ViewportSize {
  const normalizedZoomFactor = normalizeZoomFactor(zoomFactor);
  const horizontalDelta = direction.includes("east")
    ? delta.x
    : direction.includes("west")
      ? -delta.x
      : 0;
  const verticalDelta = direction.includes("south")
    ? delta.y
    : direction.includes("north")
      ? -delta.y
      : 0;
  const desiredWidth = start.width + horizontalDelta / normalizedZoomFactor;
  const desiredHeight = start.height + verticalDelta / normalizedZoomFactor;
  if (validAspectRatio(aspectRatio)) {
    const controlsWidth = horizontalDelta !== 0 || direction === "east" || direction === "west";
    const controlsHeight = verticalDelta !== 0 || direction === "north" || direction === "south";
    const primaryAxis =
      controlsWidth && !controlsHeight
        ? "width"
        : controlsHeight && !controlsWidth
          ? "height"
          : Math.abs(desiredWidth - start.width) / start.width >=
              Math.abs(desiredHeight - start.height) / start.height
            ? "width"
            : "height";
    return resizeAtAspectRatio(
      primaryAxis === "width" ? desiredWidth : desiredHeight,
      aspectRatio,
      primaryAxis,
    );
  }
  let width = clampViewportDimension(Math.round(desiredWidth));
  let height = clampViewportDimension(Math.round(desiredHeight));
  if (width * height <= MAX_VIEWPORT_AREA) return { width, height };
  if (Math.abs(horizontalDelta) >= Math.abs(verticalDelta)) {
    width = Math.max(
      MIN_VIEWPORT,
      Math.floor(MAX_VIEWPORT_AREA / height),
    );
  } else {
    height = Math.max(
      MIN_VIEWPORT,
      Math.floor(MAX_VIEWPORT_AREA / width),
    );
  }
  return { width, height };
}

const resizeFromEndRail = (start: number, pointerDelta: number, available: number): number => {
  const startEdge = start < available ? (available + start) / 2 : start;
  const targetEdge = startEdge + pointerDelta;
  return targetEdge <= available ? targetEdge * 2 - available : targetEdge;
};

const resizeFromStartRail = (start: number, pointerDelta: number, available: number): number => {
  if (start > available) {
    const distanceToFit = start - available;
    return pointerDelta <= distanceToFit
      ? start - pointerDelta
      : available - (pointerDelta - distanceToFit) * 2;
  }
  const targetEdge = (available - start) / 2 + pointerDelta;
  return targetEdge >= 0 ? available - targetEdge * 2 : available - targetEdge;
};

export function resizeBrowserViewportFromRail(
  start: ViewportSize,
  pointerDelta: { readonly x: number; readonly y: number },
  available: ViewportSize,
  zoomFactor = 1,
  direction: ViewportResizeDirection = "southeast",
  aspectRatio?: number,
): ViewportSize {
  const normalizedZoomFactor = normalizeZoomFactor(zoomFactor);
  const startWidth = start.width * normalizedZoomFactor;
  const startHeight = start.height * normalizedZoomFactor;
  const desiredWidth = direction.includes("east")
    ? resizeFromEndRail(startWidth, pointerDelta.x, available.width)
    : direction.includes("west")
      ? resizeFromStartRail(startWidth, pointerDelta.x, available.width)
      : startWidth;
  const desiredHeight = direction.includes("south")
    ? resizeFromEndRail(startHeight, pointerDelta.y, available.height)
    : direction.includes("north")
      ? resizeFromStartRail(startHeight, pointerDelta.y, available.height)
      : startHeight;
  const widthDelta = desiredWidth - startWidth;
  const heightDelta = desiredHeight - startHeight;
  return resizeFreeformViewport(
    start,
    {
      x: direction.includes("west") ? -widthDelta : widthDelta,
      y: direction.includes("north") ? -heightDelta : heightDelta,
    },
    normalizedZoomFactor,
    direction,
    aspectRatio,
  );
}

