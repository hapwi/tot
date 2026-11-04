import type { ChatSession } from "./session.ts";
import type { NativeDraftPhoto } from "./draft.ts";
import { uploadBytes } from "../attachment-upload.ts";
import type { ChatMethods } from "../../../../src/shared/chat-contracts.ts";
import { ChatAcceptanceUnknown } from "./rpc.ts";

/** Native drafts use the same signed upload and asset APIs as T3 Code (MIT, vendor/t3/LICENSE). */
export function uploadChatAttachment(session: ChatSession, file: File, onProgress: (progress: number) => void) {
  const abort = new AbortController();
  let transfer: ReturnType<typeof uploadBytes> | undefined;
  const done = (async (): Promise<NativeDraftPhoto> => {
    const upload = await session.thread.rpc.request("attachments.createUploadUrl", {
      type: file.type.startsWith("image/") ? "image" : "file",
      name: file.name, mimeType: file.type || "application/octet-stream", sizeBytes: file.size,
    } as ChatMethods["attachments.createUploadUrl"]["input"], { mutation: true });
    abort.signal.throwIfAborted();
    const target = new URL(upload.relativeUrl, location.origin);
    if (!upload.relativeUrl.startsWith("/") || target.origin !== location.origin)
      throw new Error("The attachment upload address changed origin.");
    transfer = uploadBytes(file, onProgress, { url: target.href, headers: {}, signal: abort.signal });
    await transfer.done;
    abort.signal.throwIfAborted();
    // A preview is optional after the bytes are stored; the draft keeps its local image.
    const asset = await session.thread.rpc.request("assets.createUrl", {
      resource: { _tag: "attachment", attachmentId: upload.attachmentId, fileName: file.name, mimeType: file.type, disposition: "inline" },
    }).catch(() => null);
    abort.signal.throwIfAborted();
    let previewUrl = "";
    if (asset) {
      const url = new URL(asset.relativeUrl, location.origin);
      if (asset.relativeUrl.startsWith("/") && url.origin === location.origin)
        previewUrl = url.href;
    }
    return {
      id: upload.attachmentId, nativeAttachmentId: upload.attachmentId, environmentId: session.environmentId,
      type: file.type.startsWith("image/") ? "image" : "file", name: file.name,
      mimeType: file.type || "application/octet-stream", sizeBytes: file.size, url: previewUrl,
    };
  })();
  return {
    done: done.catch(error => {
      if (error instanceof ChatAcceptanceUnknown)
        throw new Error("The attachment preparation could not be confirmed. Your original is kept; retry.", { cause: error });
      throw error;
    }),
    abort: () => { abort.abort(); transfer?.abort(); },
  };
}
