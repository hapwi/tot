import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ChatAttachmentId, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@t3tools/contracts";
import type { ChatImageAttachment, ThreadId } from "@t3tools/contracts";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import {
  MAX_TOOL_OUTPUT_IMAGES,
  MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH,
} from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import {
  chatAttachmentStableKey,
  createDeterministicAttachmentId,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import { inferImageExtension, parseBase64DataUrl } from "../imageMime.ts";

type PublicImageItem =
  | {
      readonly type: "imageGeneration";
      readonly status: string;
      readonly result: string;
      readonly savedPath?: string | null;
      readonly failure?: unknown;
    }
  | {
      readonly type: "dynamicToolCall";
      readonly tool: string;
      readonly status: string;
      readonly arguments: unknown;
      readonly success?: boolean | null;
      readonly contentItems?: ReadonlyArray<{
        readonly type: string;
        readonly imageUrl?: string;
      }> | null;
    };
export type AssistantImage = { readonly mimeType: string; readonly bytes: Uint8Array };

function imageBytes(url: string): AssistantImage | null {
  if (url.length > MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH + 100) return null;
  const parsed = parseBase64DataUrl(url);
  if (!parsed || !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(parsed.mimeType))
    return null;
  const bytes = Buffer.from(parsed.base64, "base64");
  if (
    !bytes.length ||
    bytes.length > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES ||
    !readImageDimensions(bytes)
  )
    return null;
  return { mimeType: parsed.mimeType, bytes };
}

export function publicAssistantImages(item: PublicImageItem): ReadonlyArray<AssistantImage> {
  if (item.status !== "completed") return [];
  if (item.type === "imageGeneration") {
    if (item.failure) return [];
    const image = imageBytes(
      item.result.startsWith("data:") ? item.result : `data:image/png;base64,${item.result}`,
    );
    return image ? [image] : [];
  }
  if (item.success === false || !/^(?:functions\.)?exec$/.test(item.tool)) return [];
  const args = item.arguments;
  const code =
    typeof args === "string"
      ? args
      : args && typeof args === "object" && "code" in args
        ? args.code
        : null;
  if (typeof code !== "string" || !/\bgeneratedImage\s*\(/.test(code)) return [];
  const images: AssistantImage[] = [];
  for (const block of item.contentItems ?? []) {
    if (images.length === MAX_TOOL_OUTPUT_IMAGES) break;
    const image =
      block.type === "inputImage" && typeof block.imageUrl === "string"
        ? imageBytes(block.imageUrl)
        : null;
    if (image) images.push(image);
  }
  return images;
}

// Codex can omit the inline bytes after saving the image. Only trust the native
// completion event and the current provider thread's own output directory.
export async function resolveAssistantImages(
  item: PublicImageItem,
  threadId: string | undefined,
  home: string | undefined,
): Promise<ReadonlyArray<AssistantImage>> {
  const inline = publicAssistantImages(item);
  if (
    inline.length || item.type !== "imageGeneration" || item.status !== "completed" ||
    item.failure != null || !item.savedPath || !threadId || !/^[a-zA-Z0-9_-]+$/.test(threadId)
  ) return inline;

  try {
    const root = await realpath(home || join(homedir(), ".codex"));
    const directory = join(root, "generated_images", threadId);
    const path = resolve(root, "generated_images", threadId, item.savedPath);
    if (dirname(path) !== directory || await realpath(path) !== path) return [];
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size || stat.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) return [];
      const bytes = Buffer.alloc(stat.size);
      const { bytesRead } = await file.read(bytes);
      if (bytesRead !== stat.size || !readImageDimensions(bytes)) return [];
      // readImageDimensions only recognizes PNG, JPEG, GIF and WebP.
      const mimeType = bytes[0] === 0x89 ? "image/png" : bytes[0] === 0xff ? "image/jpeg"
        : bytes[0] === 0x47 ? "image/gif" : "image/webp";
      return [{ bytes, mimeType }];
    } finally {
      await file.close();
    }
  } catch {
    // An expired or inaccessible provider file must not abort the conversation.
    return [];
  }
}

export const persistAssistantImages = Effect.fn("persistAssistantImages")(function* (input: {
  readonly threadId: ThreadId;
  readonly messageId: string;
  readonly attachmentsDir: string;
  readonly images: ReadonlyArray<AssistantImage>;
  readonly fileSystem: FileSystem.FileSystem;
}) {
  const attachments: ChatImageAttachment[] = [];
  yield* input.fileSystem.makeDirectory(input.attachmentsDir, { recursive: true });
  for (const [index, image] of input.images.entries()) {
    const id = createDeterministicAttachmentId(
      input.threadId,
      chatAttachmentStableKey(input.messageId, index, image.bytes),
    );
    if (!id) return yield* Effect.die("Invalid assistant image thread identity.");
    const attachment: ChatImageAttachment = {
      type: "image",
      id: ChatAttachmentId.make(id),
      name: `Generated image${index ? ` ${index + 1}` : ""}${inferImageExtension({ mimeType: image.mimeType })}`,
      mimeType: image.mimeType,
      sizeBytes: image.bytes.byteLength,
    };
    const destination = resolveAttachmentPath({ attachmentsDir: input.attachmentsDir, attachment });
    if (!destination) return yield* Effect.die("Invalid assistant image attachment identity.");
    yield* input.fileSystem.writeFile(destination, image.bytes);
    attachments.push(attachment);
  }
  return attachments;
});
