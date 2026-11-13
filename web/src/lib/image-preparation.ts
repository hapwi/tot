// Adapted from T3 Code imageCompression.ts and imageAttachmentSize.ts (MIT),
// revision 13aa882c22d584de5388dfce3b3ca413387ba059. See vendor/t3/LICENSE.
import {
  MAX_PHOTO_BYTES,
  MAX_PHOTO_EDGE,
  MAX_PHOTO_PIXELS,
  MAX_PHOTO_SOURCE_BYTES,
} from "../../../src/photo-limits.ts";

export function normalizeImage(file: File): File {
  const type = file.type.toLowerCase();
  if (type && type !== "application/octet-stream") return file;
  const mime = (
    {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      webp: "image/webp",
      heic: "image/heic",
      heif: "image/heif",
    } as Record<string, string>
  )[file.name.split(".").at(-1)?.toLowerCase() ?? ""];
  return mime ? new File([file], file.name, { type: mime, lastModified: file.lastModified }) : file;
}

// Binary bytes go to T3 unchanged, with no multipart/base64 expansion. Claude
// adapters may base64-encode later; this leaves room below the documented 5 MB
// encoded-image limit of partner-hosted Claude. The adapter remains authoritative.
export function preparedImageBudget(modelId = "") {
  return /claude/i.test(modelId)
    ? Math.min(MAX_PHOTO_BYTES, Math.floor(3.5 * 1024 * 1024))
    : MAX_PHOTO_BYTES;
}

export function fitImage(width: number, height: number, edge = MAX_PHOTO_EDGE) {
  const scale = Math.min(1, edge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

const jpegStartOfFrame = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

// Reject implausible PNG/JPEG dimensions before allocating a decoded bitmap.
export function headerDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a)
    return { width: view.getUint32(16), height: view.getUint32(20) };
  if (bytes[0] !== 255 || bytes[1] !== 216) return null;
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 255) return null;
    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset++;
      continue;
    }
    const length = view.getUint16(offset + 2);
    if (length < 2 || offset + length + 2 > bytes.length) return null;
    if (jpegStartOfFrame.has(marker) && length >= 7)
      return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
    offset += length + 2;
  }
  return null;
}

type DecodedImage = { source: CanvasImageSource; width: number; height: number; close: () => void };

async function decode(file: File): Promise<DecodedImage> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => bitmap.close(),
      };
    } catch {
      /* Safari's image element can decode some formats its bitmap API cannot. */
    }
  }
  return decodeWithImageElement(file);
}

async function decodeWithImageElement(file: File): Promise<DecodedImage> {
  const url = URL.createObjectURL(file);
  let decoded: DecodedImage | undefined;
  let failure: Error | undefined;
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    if (width && height) {
      const context = canvas.getContext("2d");
      if (context) context.drawImage(image, 0, 0);
      else failure = new Error("This browser could not prepare the photo. Your original is kept.");
    }
    if (!failure) decoded = { source: canvas, width, height, close: () => {} };
  } catch {
    failure = new Error(
      "This browser could not decode the photo. Your original is kept; try exporting it as PNG or JPEG.",
    );
  }
  // The object URL stays alive through the awaited decode, then this binding releases it on every exit.
  if (url) URL.revokeObjectURL(url);
  if (failure) throw failure;
  if (!decoded)
    throw new Error(
      "This browser could not decode the photo. Your original is kept; try exporting it as PNG or JPEG.",
    );
  return decoded;
}

export async function prepareImage(original: File, modelId = ""): Promise<File> {
  const file = normalizeImage(original);
  if (!file.type.startsWith("image/")) throw new Error("Choose an image file such as PNG or JPEG.");
  if (file.size > MAX_PHOTO_SOURCE_BYTES)
    throw new Error(
      "This source exceeds 50 MiB and is too large to safely prepare on this device. Your original is kept; export a smaller image.",
    );
  const budget = preparedImageBudget(modelId);
  // Preserve GIF/WebP animation rather than silently flatten it.
  if (["image/gif", "image/webp"].includes(file.type)) {
    if (file.size <= budget) return file;
    throw new Error(
      "This animation is too large for the selected model. Your original is kept; export a still PNG or JPEG.",
    );
  }
  const size = headerDimensions(new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer()));
  if (size && (!size.width || !size.height || size.width * size.height > MAX_PHOTO_PIXELS))
    throw new Error(
      "This image is too large to decode safely. Your original is kept; export a smaller image.",
    );
  // Supported, bounded originals need no bitmap/canvas round trip. This also lets
  // screenshot uploads survive a browser decoder failure (as in T3's upload path).
  if (
    size &&
    ["image/png", "image/jpeg"].includes(file.type) &&
    Math.max(size.width, size.height) <= MAX_PHOTO_EDGE &&
    file.size <= budget
  )
    return file;
  const image = await decode(file);
  try {
    if (!image.width || !image.height || image.width * image.height > MAX_PHOTO_PIXELS)
      throw new Error("This image is too large to prepare safely on this device.");
    const target = fitImage(image.width, image.height);
    const supported = ["image/png", "image/jpeg"].includes(file.type);
    if (
      supported &&
      target.width === image.width &&
      target.height === image.height &&
      file.size <= budget
    )
      return file;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context)
      throw new Error("This browser could not prepare the photo. Your original is kept.");
    const encode = (mime: string, quality?: number) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));
    for (const scale of [1, 0.85, 0.7]) {
      canvas.width = Math.max(1, Math.round(target.width * scale));
      canvas.height = Math.max(1, Math.round(target.height * scale));
      context.imageSmoothingQuality = "high";
      context.drawImage(image.source, 0, 0, canvas.width, canvas.height);
      // Keep screenshot text lossless whenever it fits, before trying lossy codecs.
      if (file.type === "image/png") {
        const png = await encode("image/png");
        if (png && png.size <= budget)
          return new File([png], file.name, { type: "image/png", lastModified: file.lastModified });
      }
      for (const mime of ["image/webp", "image/jpeg"]) {
        if (mime === "image/jpeg") {
          context.fillStyle = "#fff";
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image.source, 0, 0, canvas.width, canvas.height);
        }
        for (const quality of [0.94, 0.88, 0.8]) {
          const blob = await encode(mime, quality);
          if (blob?.type === mime && blob.size <= budget)
            return new File(
              [blob],
              `${file.name.replace(/\.[^.]+$/, "") || "Screenshot"}.${mime === "image/webp" ? "webp" : "jpg"}`,
              { type: mime, lastModified: file.lastModified },
            );
          if (blob?.type !== mime) break;
        }
      }
    }
    throw new Error(
      "The photo could not fit the selected model’s upload limit while retaining readable detail. Your original is kept; crop it or export a smaller copy.",
    );
  } finally {
    image.close();
  }
}
