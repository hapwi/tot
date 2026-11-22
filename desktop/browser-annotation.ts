// Adapted from T3 Code PreviewManager.pickElement (MIT, T3-LICENSE.txt).
import type { WebContents } from "electron";
import { capturePage } from "./capture.ts";
import { isPreviewAnnotationPayload } from "./browser-annotation-payload.ts";
import type {
  PreviewAnnotationPayload,
  DesktopPreviewAnnotationTheme,
} from "./browser-annotation-types.ts";

const active = new WeakMap<WebContents, () => void>();
export function cancelBrowserAnnotation(wc: WebContents) {
  active.get(wc)?.();
}
export function pickBrowserAnnotation(
  wc: WebContents,
  theme?: DesktopPreviewAnnotationTheme,
  viewportScale = 1,
): Promise<PreviewAnnotationPayload | null> {
  active.get(wc)?.();
  if (wc.isDestroyed()) return Promise.resolve(null);
  const ipc = wc.ipc;
  return new Promise((resolve, reject) => {
    let settled = false;
    let capturing = false;
    const cleanup = () => {
      if (active.get(wc) === cancel) active.delete(wc);
      ipc.removeListener("tot:browser-annotation:picked", receive);
      wc.removeListener("destroyed", cancel);
      wc.removeListener("did-start-navigation", navigated);
    };
    const finish = (value: PreviewAnnotationPayload | null, error?: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!wc.isDestroyed()) wc.send("tot:browser-annotation:captured");
      if (error) reject(error);
      else resolve(value);
    };
    const cancel = () => {
      if (!wc.isDestroyed()) wc.send("tot:browser-annotation:cancel");
      finish(null);
    };
    const navigated = (_event: unknown, _url: string, _inPlace: boolean, mainFrame: boolean) => {
      if (mainFrame) cancel();
    };
    const receive = async (
      event: Electron.IpcMainEvent,
      value: unknown,
      rawRect: unknown,
      _submission: unknown,
      rawScale: unknown,
    ) => {
      if (settled || capturing || wc.isDestroyed() || event.senderFrame !== wc.mainFrame) return;
      if (value === null) {
        finish(null);
        return;
      }
      const serialized = JSON.stringify(value);
      if (
        !serialized ||
        serialized.length > 1024 * 1024 ||
        !isPreviewAnnotationPayload(value) ||
        value.pageUrl !== wc.getURL()
      ) {
        finish(null, new Error("The selected page changed. Annotate it again."));
        return;
      }
      capturing = true;
      const annotation: PreviewAnnotationPayload = { ...value, screenshot: null };
      try {
        const image = await capturePage(wc, () => !settled, { stayHidden: true });
        if (settled || wc.isDestroyed()) return;
        const size = image.getSize();
        const rect = rawRect as { x?: number; y?: number; width?: number; height?: number } | null;
        const scale =
          (typeof rawScale === "number" &&
          Number.isFinite(rawScale) &&
          rawScale > 0 &&
          rawScale <= 8
            ? rawScale
            : 1) * viewportScale;
        if (
          rect &&
          [rect.x, rect.y, rect.width, rect.height].every(
            (v) => typeof v === "number" && Number.isFinite(v),
          )
        ) {
          const x = Math.max(0, Math.min(size.width - 1, Math.floor(rect.x! * scale)));
          const y = Math.max(0, Math.min(size.height - 1, Math.floor(rect.y! * scale)));
          const width = Math.min(size.width - x, Math.max(1, Math.ceil(rect.width! * scale)));
          const height = Math.min(size.height - y, Math.max(1, Math.ceil(rect.height! * scale)));
          const crop = image.crop({ x, y, width, height });
          annotation.screenshot = {
            dataUrl: crop.toDataURL(),
            width,
            height,
            cropRect: { x: x / scale, y: y / scale, width: width / scale, height: height / scale },
          };
        }
        finish(annotation);
      } catch {
        // The selected element references remain useful even if image capture fails.
        finish(annotation);
      }
    };
    active.set(wc, cancel);
    ipc.on("tot:browser-annotation:picked", receive);
    wc.once("destroyed", cancel);
    wc.on("did-start-navigation", navigated);
    wc.focus();
    wc.send("tot:browser-annotation:start", theme ?? null, false);
  });
}
