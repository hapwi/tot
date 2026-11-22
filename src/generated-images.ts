import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, extname } from "node:path";
import { browserScreenshotDirectory } from "./artifacts.ts";
import { MAX_FILES, stageFile, type ProofPost } from "./proof-attachments.ts";
import type { TotToolArguments } from "./shared/tool-contracts.ts";

const IMAGE_TYPES = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const isBrowserCapture = (path: string, directory: string) =>
  dirname(path) === directory &&
  /^browser-screenshot-[a-z0-9-]{1,40}-[a-z0-9]+-[a-f0-9]{8}\.png$/.test(basename(path));

export interface GeneratedImagePost {
  posted: string;
  files: number;
}

/**
 * Shows Tot-created workspace images and saved Tot browser screenshots as native attachments.
 * These images are independent of worker evidence. The message ID follows the exact bytes
 * and caption, so a retry is recorded once by the native thread.
 */
export async function attachGeneratedImages(
  input: TotToolArguments["tot_attach_image"],
  post: ProofPost,
  workspace: string,
  directory: string,
  dataDir: string,
): Promise<GeneratedImagePost> {
  const paths = input.paths ?? [];
  if (!paths.length || paths.length > MAX_FILES || paths.some((path) => typeof path !== "string"))
    throw new Error(`Give between 1 and ${MAX_FILES} absolute image paths.`);
  if (paths.some((path) => !IMAGE_TYPES.has(extname(path).toLowerCase())))
    throw new Error("Give PNG, JPEG, WebP or GIF images.");
  const caption =
    typeof input.caption === "string" ? input.caption.replace(/\s+/g, " ").trim() : "";
  if (caption.length > 300) throw new Error("Keep the caption to 300 characters.");
  let root: string;
  try {
    root = realpathSync(workspace);
  } catch {
    throw new Error("Tot's workspace is not available.");
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const captures = browserScreenshotDirectory(dataDir);
  const files = paths.map((path) => {
    const real = realpathSync(path);
    return stageFile(
      path,
      [isBrowserCapture(real, captures) ? captures : root],
      directory,
      "That image is outside Tot's workspace and saved browser screenshots.",
    );
  });
  const messageId = `tot-image:${createHash("sha256")
    .update(JSON.stringify(["tot-image-v2", caption, files.map((file) => file.sha256)]))
    .digest("hex")
    .slice(0, 40)}`;
  const text = [caption || "Here is the image.", "", ...files.map((file) => `- ${file.name}`)].join(
    "\n",
  );
  await post.post({ messageId, text, files });
  return { posted: messageId, files: files.length };
}

/** Publish only the screenshot returned by the scoped browser call. */
export async function attachBrowserScreenshot(
  path: string,
  caption: string,
  scope: readonly string[],
  post: ProofPost,
  directory: string,
  dataDir: string,
) {
  const captures = browserScreenshotDirectory(dataDir);
  const real = realpathSync(path);
  if (!isBrowserCapture(real, captures)) throw new Error("Tot could not read the browser capture.");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = stageFile(real, [captures], directory);
  const messageId = `tot-image:${createHash("sha256")
    .update(JSON.stringify(["browser-screenshot", scope, caption, file.sha256]))
    .digest("hex")
    .slice(0, 40)}`;
  await post.post({ messageId, text: caption, files: [file] });
  return messageId;
}
