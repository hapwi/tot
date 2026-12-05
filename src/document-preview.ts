import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";

const MAX_BYTES = 50 * 1024 * 1024;
const TTL_MS = 60_000;

type Preview = {
  bytes: Buffer;
  name: string;
  origin: string;
  deviceId: string | null;
};

export class DocumentPreviews {
  private readonly pending = new Map<string, Preview>();
  private bytes = 0;

  issue(preview: Preview, mimeType: string) {
    if (
      (mimeType !== "application/pdf" &&
        !(mimeType === "application/octet-stream" && /\.pdf$/i.test(preview.name))) ||
      preview.bytes.length > MAX_BYTES ||
      !preview.bytes.subarray(0, 1024).includes(Buffer.from("%PDF-"))
    )
      throw new Error("This attachment is not a supported PDF.");
    if (this.pending.size >= 8 || this.bytes + preview.bytes.length > 64 * 1024 * 1024)
      throw new Error("Too many PDFs are opening. Try again shortly.");
    const token = randomBytes(32).toString("base64url");
    this.pending.set(token, preview);
    this.bytes += preview.bytes.length;
    setTimeout(() => this.remove(token), TTL_MS).unref();
    return token;
  }

  private remove(token: string) {
    const preview = this.pending.get(token);
    if (!preview) return;
    this.pending.delete(token);
    this.bytes -= preview.bytes.length;
  }

  consume(token: unknown, origin: string, deviceActive: (id: string) => boolean) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return;
    const preview = this.pending.get(token);
    if (!preview || preview.origin !== origin) return;
    this.remove(token);
    if (preview.deviceId && !deviceActive(preview.deviceId)) return;
    return preview;
  }
}

export function sendAttachmentDownload(
  res: ServerResponse,
  name: string,
  bytes: Buffer,
  mime = "application/octet-stream",
) {
  res.setHeader("content-type", mime);
  res.setHeader("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader("content-security-policy", "default-src 'none'; sandbox");
  res.setHeader("x-content-type-options", "nosniff");
  return res.end(bytes);
}
