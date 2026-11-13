import type { ContextMenuParams, MenuItemConstructorOptions, WebContents } from "electron";

type ImageContents = Pick<WebContents, "isDestroyed" | "copyImageAt" | "downloadURL">;

/** Only the image explicitly chosen in the native menu may bypass the app-origin download gate. */
export class ImageMenu {
  private pending: { contents: ImageContents; url: string; until: number } | null = null;
  private failed: (error: unknown) => void;
  constructor(failed: (error: unknown) => void) {
    this.failed = failed;
  }

  items(
    contents: ImageContents,
    params: Pick<ContextMenuParams, "mediaType" | "hasImageContents" | "srcURL" | "x" | "y">,
  ): MenuItemConstructorOptions[] {
    if (params.mediaType !== "image" || !params.hasImageContents) return [];
    const downloadable = /^(?:https?:|blob:|data:image\/)/i.test(params.srcURL);
    return [
      {
        label: "Copy image",
        click: () => {
          if (!contents.isDestroyed()) contents.copyImageAt(params.x, params.y);
        },
      },
      {
        label: "Save image as…",
        enabled: downloadable,
        click: () => {
          if (contents.isDestroyed() || !downloadable) return;
          this.pending = { contents, url: params.srcURL, until: Date.now() + 30_000 };
          try {
            contents.downloadURL(params.srcURL);
          } catch (error) {
            this.pending = null;
            this.failed(error);
          }
        },
      },
    ];
  }

  consume(url: string, contents: ImageContents | undefined) {
    if (
      !this.pending ||
      this.pending.contents !== contents ||
      this.pending.url !== url ||
      this.pending.until < Date.now()
    )
      return false;
    this.pending = null;
    return true;
  }
}

export function imageSaveName(mime: string) {
  const extensions: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/avif": "avif",
    "image/svg+xml": "svg",
  };
  return `image.${extensions[mime] ?? "png"}`;
}
