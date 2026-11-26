import type { WebContents, NativeImage, Size } from "electron";
// Adapted from T3 Code PreviewManager.capturePageWithRetry (MIT, T3-LICENSE.txt).
import { setTimeout as delay } from "node:timers/promises";
import { waitForBrowserViewport } from "./browser-viewport.ts";

export async function waitForBrowserCapturePaint(
  wc: Pick<WebContents, "isDestroyed" | "executeJavaScriptInIsolatedWorld">,
) {
  await waitForBrowserViewport(wc);
  if (wc.isDestroyed()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      wc.executeJavaScriptInIsolatedWorld(1004, [{ code: `(async () => {
        if (document.readyState === "loading") {
          await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
        }
        await document.fonts?.ready;
        const transitions = document.getAnimations().filter(animation =>
          animation.playState === "running" && animation.effect?.getComputedTiming().endTime <= 500);
        await Promise.allSettled(transitions.map(animation => animation.finished));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return null;
      })()` }]),
      // An occluded renderer can throttle animation frames. Don't stall its screenshot.
      new Promise<void>((resolve) => { timer = setTimeout(resolve, 500); }),
    ]);
  } catch {
    // Navigation may replace the world while waiting. Capture still checks the tab identity.
  } finally {
    clearTimeout(timer);
  }
  await waitForBrowserViewport(wc);
}
export async function capturePage(
  wc: Pick<WebContents, "isDestroyed" | "capturePage">,
  current = () => true,
  options?: Parameters<WebContents["capturePage"]>[1],
  attempts = 3,
) {
  let error;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (wc.isDestroyed() || !current()) throw new Error("This preview tab has closed or changed.");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const image = await Promise.race([
        wc.capturePage(undefined, options),
        new Promise<NativeImage>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Preview capture timed out. Try again.")),
            1000,
          );
        }),
      ]);
      if (wc.isDestroyed() || !current())
        throw new Error("This preview tab has closed or changed.");
      if (image.isEmpty()) throw new Error("The preview has not painted yet.");
      return image;
    } catch (cause) {
      error = cause;
    } finally {
      clearTimeout(timer);
    }
    if (attempt + 1 < attempts) await delay(120);
  }
  throw error;
}

/** Preserve native pixels so screenshot and page coordinate spaces stay consistent. */
export async function captureBrowserSnapshot(
  wc: Pick<WebContents, "isDestroyed" | "capturePage">,
  current: () => boolean,
  surfaceCapture: () => Promise<string>,
  normalize: (image: NativeImage) => NativeImage = (image) => image,
) {
  try {
    const image = await capturePage(wc, current, { stayHidden: true }, 1);
    return normalize(image).toPNG({ scaleFactor: 1 }).toString("base64");
  } catch (error) {
    if (wc.isDestroyed() || !current()) throw error;
    const data = await surfaceCapture();
    if (wc.isDestroyed() || !current()) throw new Error("This preview tab has closed or changed.");
    return data;
  }
}

/** Device emulation can place the displayed page in one corner of a larger backing bitmap. */
export function cropEmulatedPreviewCapture(image: NativeImage, view: Size, displayScale: number) {
  const size = image.getSize();
  // Electron returns captured pixels even when the native view is measured in logical points.
  const width = Math.min(size.width, Math.round(view.width * displayScale));
  const height = Math.min(size.height, Math.round(view.height * displayScale));
  return width > 0 && height > 0 && (width < size.width || height < size.height)
    ? image.crop({ x: 0, y: 0, width, height })
    : image;
}
