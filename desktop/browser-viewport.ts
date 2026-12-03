import { DEVICE_PRESETS, validViewport, type BrowserViewport } from "../src/shared/browser-viewport.ts";
export * from "../src/shared/browser-viewport.ts";

export function browserViewport(value: BrowserViewport | null): BrowserViewport | null {
  if (value === null) return null;
  if (!value || !validViewport(value.width, value.height))
    throw new Error("Use dimensions from 240 to 3840 pixels, with at most 8,294,400 total pixels.");
  const presetId = DEVICE_PRESETS.find((preset) => preset.id === value.presetId)?.id;
  return { width: value.width, height: value.height, ...(presetId ? { presetId } : {}) };
}

export function fitViewport(viewport: BrowserViewport, width: number, height: number) {
  const scale = Math.max(0.01, Math.min(1, width / viewport.width, height / viewport.height));
  return {
    width: Math.max(1, Math.floor(viewport.width * scale)),
    height: Math.max(1, Math.floor(viewport.height * scale)),
    scale,
  };
}

// Device metrics belong to the debugger session and survive renderer navigation, unlike
// Electron's renderer-local device emulation. The logical desktop size stays independent
// of the scaled native surface. See T3 Code ServerBrowser.applyZoom (MIT, T3-LICENSE.txt).
const appliedViewports = new WeakMap<object, {
  key: string;
  scale: number;
  paintedSize?: { width: number; height: number };
}>();
const viewportUpdates = new WeakMap<object, Promise<boolean>>();
const requestedViewports = new WeakMap<object, string>();
const observedDebuggers = new WeakSet<object>();
export function applyBrowserViewport(
  wc: {
    debugger: {
      on(event: "detach", listener: () => void): unknown;
      isAttached(): boolean;
      attach(version: string): unknown;
      sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
    };
  },
  viewport: BrowserViewport | null,
  bounds: { width: number; height: number },
  platform = process.platform,
): Promise<boolean> {
  if (bounds.width < 1 || bounds.height < 1) return Promise.resolve(false);
  const scale = viewport
    ? Math.min(1, bounds.width / viewport.width, bounds.height / viewport.height)
    : 1;
  const key = viewport ? `${viewport.width}:${viewport.height}:${scale}` : "native";
  requestedViewports.set(wc, key);
  if (!observedDebuggers.has(wc)) {
    observedDebuggers.add(wc);
    wc.debugger.on("detach", () => appliedViewports.delete(wc));
  }
  const update = (viewportUpdates.get(wc) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      if (requestedViewports.get(wc) !== key) return false;
      if (appliedViewports.get(wc)?.key === key && wc.debugger.isAttached()) return false;
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      if (viewport)
        await wc.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
          width: viewport.width,
          height: viewport.height,
          screenWidth: viewport.width,
          screenHeight: viewport.height,
          deviceScaleFactor: 0,
          mobile: false,
          scale,
          // Keep Chromium from resizing the Mac native surface to the emulated
          // dimensions. Electron already sizes it to the fitted work-area frame.
          ...(platform === "darwin" ? { dontSetVisibleSize: true } : {}),
        });
      else await wc.debugger.sendCommand("Emulation.clearDeviceMetricsOverride");
      appliedViewports.set(wc, {
        key,
        scale,
        ...(viewport && {
          paintedSize: {
            width: Math.max(1, Math.floor(viewport.width * scale)),
            height: Math.max(1, Math.floor(viewport.height * scale)),
          },
        }),
      });
      return true;
    });
  viewportUpdates.set(wc, update);
  return update;
}

/** Input and snapshots observe the most recent coalesced native layout update. */
export async function waitForBrowserViewport(wc: object) {
  let previous: Promise<boolean> | undefined;
  while (viewportUpdates.get(wc) !== previous) {
    previous = viewportUpdates.get(wc);
    await previous;
  }
}

/** The page paints at the fitted scale, even when Electron captures a larger backing bitmap. */
export const browserCaptureSize = (wc: object) => appliedViewports.get(wc)?.paintedSize;

/** Electron dispatches CDP input in the scaled native surface, while locators use page CSS pixels. */
export function browserInputParams(wc: object, method: string, params: Record<string, unknown>) {
  const scale = appliedViewports.get(wc)?.scale ?? 1;
  if (scale === 1) return params;
  const scaled = (point: Record<string, unknown>, keys: string[]) =>
    Object.fromEntries(
      Object.entries(point).map(([key, value]) => [
        key,
        keys.includes(key) && typeof value === "number" && Number.isFinite(value)
          ? value * scale
          : value,
      ]),
    );
  if (method === "Input.dispatchMouseEvent") return scaled(params, ["x", "y", "deltaX", "deltaY"]);
  if (method === "Input.dispatchTouchEvent" && Array.isArray(params.touchPoints))
    return {
      ...params,
      touchPoints: params.touchPoints.map((point) =>
        scaled(point, ["x", "y", "radiusX", "radiusY"]),
      ),
    };
  return params;
}
