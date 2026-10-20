import type { WebContents, NativeImage } from "electron";
// Adapted from T3 Code PreviewManager.capturePageWithRetry (MIT, T3-LICENSE.txt).
// Adapted from T3 Code PreviewManager.capturePageWithRetry (MIT, T3-LICENSE.txt).
import { setTimeout as delay } from "node:timers/promises";
export async function capturePage(
  wc: Pick<WebContents, "isDestroyed" | "capturePage">,
  current = () => true,
) {
  let error;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (wc.isDestroyed() || !current()) throw new Error("This preview tab has closed or changed.");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const image = await Promise.race([
        wc.capturePage(),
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
    if (attempt < 2) await delay(120);
  }
  throw error;
}
