import type { Photo } from "../api.ts";

export type AttachmentDraft = {
  id: string;
  name: string;
  url: string;
  photo?: Photo;
  file?: Pick<File, "type" | "size">;
  error?: string;
};

/** Local previews do not wait for either upload, and never become native attachment IDs. */
export function localAttachment(item: AttachmentDraft): Photo {
  return item.photo
    ? { ...item.photo, url: item.url || item.photo.url }
    : {
        id: item.id,
        name: item.name,
        url: item.url,
        type: item.file?.type.startsWith("image/") ? "image" : "file",
        mimeType: item.file?.type ?? "application/octet-stream",
        sizeBytes: item.file?.size ?? 0,
      };
}

/** Upload completion keeps the draft identity and local preview until the draft releases it. */
export function completeAttachment<T extends AttachmentDraft>(item: T, photo: Photo) {
  return {
    ...item,
    name: photo.name,
    url: item.url.startsWith("blob:") ? item.url : photo.url,
    photo,
    uploading: false,
    phase: undefined,
    progress: undefined,
    error: undefined,
  };
}

/** Browser File handles do not survive reload; retain an explicit recovery record until uploaded. */
export function attachmentRecovery(item: AttachmentDraft): Photo & { needsReattach?: boolean } {
  return item.photo
    ? "nativeAttachmentId" in item.photo
      ? { ...item.photo, id: item.id }
      : item.photo
    : { ...localAttachment(item), url: "", needsReattach: true };
}

/** Join the existing upload queue instead of starting another upload or polling it. */
export function awaitAttachments(
  ids: readonly string[],
  source: {
    current: () => readonly AttachmentDraft[];
    subscribe: (listener: () => void) => () => void;
  },
): Promise<Photo[]> {
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    const check = () => {
      const items = ids.map((id) => source.current().find((item) => item.id === id));
      const error = items.some((item) => !item)
        ? "An attachment was removed. Your draft is retained."
        : items.find((item) => item?.error)?.error;
      if (error) {
        unsubscribe();
        reject(new Error(error));
      } else if (items.every((item) => item?.photo)) {
        unsubscribe();
        resolve(items.map((item) => item!.photo!));
      }
    };
    unsubscribe = source.subscribe(check);
    check();
  });
}
