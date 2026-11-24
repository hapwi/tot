import type { WebContents, NativeImage, Size } from "electron";
// Adapted from T3 Code PreviewManager.capturePageWithRetry (MIT, T3-LICENSE.txt).
// Adapted from T3 Code PreviewManager.capturePageWithRetry (MIT, T3-LICENSE.txt).
import { setTimeout as delay } from "node:timers/promises";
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
) {
  try {
    const image = await capturePage(wc, current, { stayHidden: true }, 1);
    return image.toPNG({ scaleFactor: 1 }).toString("base64");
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
