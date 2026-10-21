import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { extname } from "node:path";
import { MAX_FILES, stageFile, type ProofPost } from "./proof-attachments.ts";
import type { TotToolArguments } from "./shared/tool-contracts.ts";

const IMAGE_TYPES = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

export interface GeneratedImagePost {
  posted: string;
  files: number;
}

/**
 * Shows images Tot itself made in its neutral workspace as normal native assistant attachments.
 * It reads only image files inside that workspace, ties them to no task, worker or pull request,
 * and records no worker evidence. The message ID follows the exact bytes and caption, so a retry is
 * recorded once by the native thread.
 */
export async function attachGeneratedImages(
  input: TotToolArguments["tot_attach_image"],
  post: ProofPost,
  workspace: string,
  directory: string,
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
  const files = paths.map((path) =>
    stageFile(path, [root], directory, "That image is outside Tot's workspace."),
  );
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
