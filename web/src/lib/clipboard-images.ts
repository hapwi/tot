import { normalizeImage } from "./image-preparation.ts";
import { MAX_PHOTO_SOURCE_BYTES } from "../../../src/photo-limits.ts";

/** Read both clipboard surfaces: Safari screenshot pastes may expose only items. */
export function clipboardImages(clipboard: Pick<DataTransfer, "items" | "files">): File[] {
  const items = Array.from(clipboard.items ?? [])
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file));
  return [
    ...items,
    ...Array.from(clipboard.files ?? [])
      .map(normalizeImage)
      .filter((file) => file.type.startsWith("image/")),
  ].map(normalizeImage);
}

// One clipboard image can be represented by distinct Files, even with different names.
// Dedupe only this paste/drop, never deliberate attachments in later interactions.
async function imageDigest(file: File) {
  // Oversized sources will be retained with a preparation error; don't allocate
  // their full contents merely to dedupe a rejected file.
  if (file.size > MAX_PHOTO_SOURCE_BYTES)
    return `oversized:${file.name}:${file.size}:${file.lastModified}`;
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

export async function distinctImages(files: File[]): Promise<File[]> {
  const seen = new Set<string>();
  const unique: File[] = [];
  for (let index = 0; index < files.length; index += 4) {
    const batch = await Promise.all(
      files
        .slice(index, index + 4)
        .map(async (file) => ({ file, digest: await imageDigest(file) })),
    );
    for (const { file, digest } of batch) {
      if (seen.has(digest)) continue;
      seen.add(digest);
      unique.push(file);
    }
  }
  return unique;
}
