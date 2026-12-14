import type { T3 } from "./t3.ts";
import { existsSync, mkdirSync, writeFileSync, readFileSync, unlinkSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { randomUUID } from "node:crypto";
import { MAX_PHOTO_BYTES, MAX_PHOTO_COUNT, MAX_TOTAL_PHOTO_BYTES } from "./photo-limits.ts";
import type { Store } from "./store.ts";
import type { StoredPhoto } from "./shared/settings.ts";
import type { T3ToolInput, T3ToolOutput } from "./shared/t3-contracts.ts";
import { readImageDimensions } from "../backend/packages/shared/src/imageDimensions.ts";

const formats = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
type ImageMime = keyof typeof formats;
const imageMime = (value: string): value is ImageMime => Object.hasOwn(formats, value);
export const photoView = (photo: StoredPhoto) => ({
  id: photo.id,
  type: photo.type ?? "image",
  name: photo.name,
  mimeType: photo.mimeType,
  sizeBytes: photo.sizeBytes,
  ...(photo.imageDimensions ? { imageDimensions: photo.imageDimensions } : {}),
  url: `/api/photo?id=${photo.id}`,
});

/** Links a native message attachment to the exact draft photo already shown by Rune. */
export function photoPreviewIds(store: Pick<Store, "get">, requestId: string) {
  const byAttachment = new Map<string, StoredPhoto>();
  for (const photoId of store.get(`message-photos:${requestId}`) ?? []) {
    const photo = store.get(`photo:${photoId}`);
    if (!photo?.providerSessionId || photo.claimed !== requestId || photo.type === "file") continue;
    const upload = store.get(`chat-upload:${photo.providerSessionId}:${photo.id}`);
    if (upload?.phase === "uploaded") byAttachment.set(upload.attachmentId, photo);
  }
  return byAttachment;
}

export function nativePhotoPreview(previews: ReturnType<typeof photoPreviewIds> | undefined, file: {
  id: string;
  type: string;
  mimeType: string;
  sizeBytes: number;
  claimedUploadId?: string;
}) {
  const draft = previews?.get(file.claimedUploadId ?? file.id);
  if (file.type !== "image" || !draft || file.mimeType !== draft.mimeType || file.sizeBytes !== draft.sizeBytes)
    return {};
  return {
    previewPhotoId: draft.id,
    ...(draft.imageDimensions ? { imageDimensions: draft.imageDimensions } : {}),
  };
}

// Records store a file name so a moved data directory still resolves. A legacy absolute path
// that no longer exists falls back to the same file name under the current photos directory.
export function resolvePhotoPath(store: Store, storedPath: string): string {
  const name = basename(storedPath);
  const current = join(store.directory, "photos", name);
  if (isAbsolute(storedPath)) return existsSync(storedPath) ? storedPath : current;
  if (name !== storedPath || name === "." || name === "..") throw new Error("Photo not found.");
  return current;
}

export async function uploadPhoto(
  t3: T3,
  store: Store,
  directory: string,
  mimeType: string | undefined,
  name: string,
  bytes: Buffer<ArrayBuffer>,
  providerSessionId: string | null = null,
  uploadedByDeviceId: string | null = null,
) {
  const type = mimeType?.startsWith("image/") ? "image" : "file";
  mimeType ||= "application/octet-stream";
  if (
    !bytes.length ||
    bytes.length > (type === "image" ? MAX_PHOTO_BYTES : 50 * 1024 * 1024) ||
    (type === "image" && !imageMime(mimeType))
  )
    throw new Error(
      "T3 accepts prepared PNG, JPEG, WebP or GIF images up to 10 MiB, and files up to 50 MiB.",
    );
  const valid =
    mimeType === "image/png"
      ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : mimeType === "image/jpeg"
        ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
        : mimeType === "image/webp"
          ? bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"
          : /^GIF8[79]a/.test(bytes.toString("ascii", 0, 6));
  if (type === "image" && !valid) throw new Error("The photo bytes do not match its image format.");
  if (mimeType === "audio/wav" && (bytes.length <= 44 || bytes.toString("ascii", 0, 4) !== "RIFF" ||
      bytes.toString("ascii", 8, 12) !== "WAVE")) throw new Error("Invalid WAV recording.");
  name = Array.from(
    String(name || `photo.${imageMime(mimeType) ? formats[mimeType] : undefined}`),
    (character) =>
      character.charCodeAt(0) < 32 || character === "/" || character === "\\" ? "_" : character,
  )
    .join("")
    .slice(0, 180);
  let prepared: T3ToolOutput<"t3_attachment_prepare_upload"> | undefined;
  if (!providerSessionId) {
    const upload: T3ToolInput<"t3_attachment_prepare_upload">["upload"] =
      type === "image" && imageMime(mimeType)
        ? { type: "image", name, mimeType, sizeBytes: bytes.length }
        : { type: "file", name, mimeType, sizeBytes: bytes.length };
    prepared = await t3.call("t3_attachment_prepare_upload", { upload });
    const connection = t3.connection();
    if (!connection) throw new Error("Authorize this T3 attachment connection first.");
    const endpoint = connection.endpoint;
    const url = new URL(prepared.relativeUrl, endpoint);
    if (!prepared.relativeUrl.startsWith("/") || url.origin !== new URL(endpoint).origin)
      throw new Error("T3 returned an invalid upload address.");
    try {
      const response = await t3.fetch(url, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": mimeType },
        body: bytes,
        signal: AbortSignal.timeout(5 * 60_000),
      });
      if (!response.ok)
        throw new Error(
          `T3 photo upload failed (${response.status}). Your photo is kept in the draft; retry the upload.`,
        );
    } catch (error) {
      // Only this app's newly minted, unsent pending upload can be released here.
      try {
        await t3.call("t3_attachment_discard", { attachmentId: prepared.attachmentId });
      } catch {
        /* T3 sweeps pending uploads after expiry. */
      }
      throw error;
    }
  }
  const connection = t3.connection();
  if (!providerSessionId && (!prepared || !connection))
    throw new Error("The T3 attachment connection changed.");
  const id = randomUUID();
  const fileName = `${id}.${imageMime(mimeType) ? formats[mimeType] : mimeType === "audio/wav" ? "wav" : "bin"}`;
  mkdirSync(join(directory, "photos"), { recursive: true, mode: 0o700 });
  writeFileSync(join(directory, "photos", fileName), bytes, { mode: 0o600 });
  const owner = providerSessionId
    ? { providerSessionId }
    : {
        attachmentId: prepared?.attachmentId,
        environmentId: connection?.environmentId,
        credentialId: connection?.credentialId,
      };
  const photo: StoredPhoto = {
    id,
    type,
    path: fileName,
    name,
    mimeType,
    sizeBytes: bytes.length,
    ...(type === "image" ? { imageDimensions: readImageDimensions(bytes) ?? undefined } : {}),
    uploadedAt: Date.now(),
    uploadedByDeviceId,
    ...owner,
  };
  store.set(`photo:${id}`, photo);
  return photoView(photo);
}

export function pendingPhotos(
  store: Store,
  ids: unknown,
  t3: T3 | null,
  providerSessionId: string | null = null,
) {
  if (
    !Array.isArray(ids) ||
    !ids.every((id: unknown): id is string => typeof id === "string") ||
    ids.length > MAX_PHOTO_COUNT ||
    new Set(ids).size !== ids.length
  )
    throw new Error(`Attach at most ${MAX_PHOTO_COUNT} images.`);
  const photos = ids.map((id) => {
    const photo = store.get(`photo:${id}`);
    const owned = photo?.providerSessionId
      ? photo.providerSessionId === providerSessionId
      : Boolean(photo?.credentialId && photo.credentialId === t3?.connection()?.credentialId);
    if (!photo || photo.claimed || !owned || Date.now() - photo.uploadedAt > 23 * 3600000)
      throw new Error("This photo upload expired or was already sent. Attach it again.");
    return photo;
  });
  if (
    photos
      .filter((photo) => photo.type !== "file")
      .reduce((total, photo) => total + photo.sizeBytes, 0) > MAX_TOTAL_PHOTO_BYTES
  )
    throw new Error(
      "T3 accepts up to 80 MiB of images per message. Remove some images or send them separately.",
    );
  return photos;
}

export async function discardPhoto(
  t3: T3,
  store: Store,
  id: string,
  providerSessionId: string | null = null,
) {
  const photo = store.get(`photo:${id}`);
  if (!photo) return;
  if (photo.providerSessionId) {
    if (photo.claimed || photo.providerSessionId !== providerSessionId)
      throw new Error("Only your own unsent photo upload can be removed.");
  } else {
    if (photo.environmentId && t3.roles) t3 = t3.roles.forEnvironment(photo.environmentId);
    if (
      photo.claimed ||
      !photo.attachmentId ||
      !photo.credentialId ||
      photo.credentialId !== t3.connection()?.credentialId
    )
      throw new Error("Only your own unsent photo upload can be removed.");
    await t3.call("t3_attachment_discard", { attachmentId: photo.attachmentId });
  }
  store.set(`photo:${id}`, null);
  try {
    unlinkSync(resolvePhotoPath(store, photo.path));
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
}

export function photoBytes(store: Store, id: string | null) {
  const photo = store.get(`photo:${id}`);
  if (!photo) throw new Error("Photo not found.");
  return {
    mimeType: photo.mimeType,
    type: photo.type ?? "image",
    name: photo.name,
    bytes: readFileSync(resolvePhotoPath(store, photo.path)),
  };
}
