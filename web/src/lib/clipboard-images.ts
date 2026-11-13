import { normalizeImage } from "./image-preparation.ts";
import { MAX_PHOTO_SOURCE_BYTES } from "../../../src/photo-limits.ts";

/** Read both clipboard surfaces: Safari screenshot pastes may expose only items. */
export function clipboardImages(clipboard: Pick<DataTransfer, "items" | "files">): File[] {
  const items = Array.from(clipboard.items ?? [])
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file));
  const files = Array.from(clipboard.files ?? [])
    .map(normalizeImage)
    .filter((file) => file.type.startsWith("image/"));
  return (files.length ? files : items).map(normalizeImage);
}

// Compare only equal-sized candidates within this interaction. Ordinary single-image pastes
// need no byte reads or secure-context-only Web Crypto API.
async function sameImage(a: File, b: File): Promise<boolean> {
  if (a === b) return true;
  if (a.size !== b.size || a.size > MAX_PHOTO_SOURCE_BYTES) return false;
  try {
    for (let offset = 0; offset < a.size; offset += 256 * 1024) {
      const end = offset + 256 * 1024;
      const [left, right] = await Promise.all([
        a.slice(offset, end).arrayBuffer(),
        b.slice(offset, end).arrayBuffer(),
      ]);
      const rightBytes = new Uint8Array(right);
      if (!new Uint8Array(left).every((value, index) => value === rightBytes[index])) return false;
    }
    return true;
  } catch {
    // An uncertain comparison must not drop an original. Its upload reports any read failure.
    return false;
  }
}

export async function distinctImages(files: File[]): Promise<File[]> {
  const unique: File[] = [];
  for (const file of files) {
    let duplicate = false;
    for (const prior of unique) {
      if (await sameImage(file, prior)) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) unique.push(file);
  }
  return unique;
}
