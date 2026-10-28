import { draftContextRecords } from "./draft-context.ts";
import { taskMessage } from "../task-context.ts";
import type { Photo } from "../api.ts";
export const chatDraftKeys = (environmentId: string, threadId: string) => {
  const prefix = `tot:chat-draft:${environmentId}:${threadId}`;
  return {
    text: prefix,
    photos: `${prefix}:photos`,
    task: `${prefix}:task`,
    context: `${prefix}:context`,
  };
};
type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;
export type NativeDraftPhoto = Photo & {
  nativeAttachmentId?: string;
  environmentId?: string;
  needsReattach?: boolean;
};

/** Copy the exact conversation's old draft once; retain its original record for recovery. */
export function importFramedDraft(
  storage: Storage,
  environmentId: string,
  threadId: string,
  keyOf: (key: string) => string = (key) => key,
): string | undefined {
  try {
    copyFramedDraft(storage, environmentId, threadId, keyOf);
  } catch {
    return "Your previous draft is retained but could not be copied. Free browser storage and reload Tot to retry.";
  }
}
function copyFramedDraft(
  storage: Storage,
  environmentId: string,
  threadId: string,
  keyOf: (key: string) => string,
) {
  const raw = chatDraftKeys(environmentId, threadId);
  const keys = {
    text: keyOf(raw.text),
    photos: keyOf(raw.photos),
    task: keyOf(raw.task),
    context: keyOf(raw.context),
  };
  const marker = keyOf(`tot:chat-draft-import:${environmentId}:${threadId}`);
  if (storage.getItem(marker)) return;
  let source: unknown;
  try {
    source = JSON.parse(storage.getItem("t3code:composer-drafts:v1") ?? "null");
  } catch {
    return;
  }
  if (!source || typeof source !== "object") return;
  const drafts = (source as { state?: { draftsByThreadKey?: Record<string, unknown> } }).state
    ?.draftsByThreadKey;
  const draft = drafts?.[`${environmentId}:${threadId}`] as
    | { prompt?: unknown; attachments?: unknown; files?: unknown }
    | undefined;
  if (!draft) return;
  const photos = nativeDraftPhotos(draft, environmentId);
  const records = draftContextRecords(draft);
  if (records.length && !storage.getItem(keys.context))
    storage.setItem(keys.context, JSON.stringify(records));
  const existing = storage.getItem(keys.text);
  if (!existing && typeof draft.prompt === "string") {
    const prompt = taskMessage(draft.prompt);
    storage.setItem(keys.text, prompt.text);
    if (prompt.references.length && !storage.getItem(keys.task))
      storage.setItem(
        keys.task,
        JSON.stringify(prompt.references.length === 1 ? prompt.references[0] : prompt.references),
      );
  }
  if (!storage.getItem(keys.photos) && photos.length)
    storage.setItem(keys.photos, JSON.stringify(photos));
  storage.setItem(marker, "1");
}

export function nativeDraftPhotos(
  draft: { attachments?: unknown; files?: unknown },
  environmentId: string,
): NativeDraftPhoto[] {
  const photos: NativeDraftPhoto[] = [];
  const arrays = [
    ...(Array.isArray(draft.attachments) ? draft.attachments : []),
    ...(Array.isArray(draft.files) ? draft.files : []),
  ];
  for (const value of arrays) {
    if (!value || typeof value !== "object") continue;
    const item = value as Record<string, unknown>;
    if (
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.mimeType !== "string" ||
      typeof item.sizeBytes !== "number"
    )
      continue;
    const image =
      typeof item.dataUrl === "string" &&
      /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(item.dataUrl);
    const uploaded = typeof item.attachmentId === "string" && item.environmentId === environmentId;
    photos.push({
      id: item.id,
      name: item.name,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      type: image || (uploaded && item.mimeType.startsWith("image/")) ? "image" : "file",
      url: image ? String(item.dataUrl) : "",
      ...(uploaded ? { nativeAttachmentId: String(item.attachmentId), environmentId } : {}),
      ...(!image && !uploaded ? { needsReattach: true } : {}),
    });
  }
  return photos;
}
