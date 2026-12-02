import { projectToolchain } from "../../foundry/commands.ts";
import { isRecord } from "../shared/json.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { Store } from "../store.ts";
import { lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, openSync, writeFileSync, closeSync, fchmodSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { authorizedProject, relativePath, projectFile, projectFiles, projectRevisionFile } from "../workbench.ts";

export const projectFilesTool: McpTool = {
  name: "tot_project_files",
  description: "Answer questions about your project's registered checkout directly. List a directory (omit path for the root) or read a text file by relative path. For shipped behavior pass revision with the release tag or full commit SHA. Use nextOffset to continue long files. Default new edits to Foundry. When the user explicitly requests a direct checkout edit, write text or copy the exact generatedImage path from this provider session. Use an existing parent directory. Delete a requested regular file by its relative path using delete.",
  inputSchema: {
    type: "object",
    properties: {
      action: { enum: ["list", "read", "write", "delete"] },
      path: { type: "string" },
      text: { type: "string" },
      generatedImage: { type: "string" },
      revision: { type: "string" },
      offset: { type: "integer", minimum: 0 },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export async function inspectProjectFiles(store: Store, projectId: string, args: Record<string, unknown>) {
  if (args.path !== undefined && typeof args.path !== "string")
    throw new Error("Use a relative project path.");
  const path = args.path ?? "";
  if (args.revision !== undefined && typeof args.revision !== "string") throw new Error("Use a Git revision string.");
  const revision = args.revision;
  if (args.action === "list") {
    if (revision !== undefined) return projectRevisionFile(store, projectId, revision, path, true);
    const directory = await projectFiles(store, projectId, path);
    return { path: directory.path, entries: directory.entries, truncated: directory.truncated };
  }
  if (args.action !== "read" || !path) throw new Error("Choose a directory to list or a file to read.");
  const offset = args.offset ?? 0;
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
    throw new Error("Use a nonnegative character offset.");
  const file = revision === undefined ? await projectFile(store, projectId, path) : await projectRevisionFile(store, projectId, revision, path, false);
  if (!("text" in file) || typeof file.text !== "string") throw new Error("Choose a text file.");
  const text = file.text.slice(offset, offset + 12000);
  const end = offset + text.length;
  return { path: file.path, ...("commit" in file && { commit: file.commit }), text, nextOffset: end < file.text.length ? end : null, truncated: file.truncated };
}

/** Report the host checkout separately from any unpublished Foundry preview. */
export async function checkoutDevCommand(store: Store, projectId: string) {
  const listing = await projectFiles(store, projectId, "");
  const names = new Set(listing.entries.map((entry) => entry.name));
  if (!names.has("package.json")) return null;
  const manifest = await projectFile(store, projectId, "package.json");
  if (manifest.kind !== "text" || manifest.truncated) return null;
  const pkg: unknown = JSON.parse(manifest.text);
  if (!isRecord(pkg)) return null;
  const { manager, runner } = projectToolchain(pkg, names);
  return {
    packageManager: manager,
    devCommand: runner && isRecord(pkg.scripts) && typeof pkg.scripts.dev === "string"
      ? runner + " run dev" : null,
  };
}

/** Commit one complete file in the bot's registered checkout, preserving existing permissions. */
export function editProjectFile(store: Store, projectId: string, args: Record<string, unknown>, nativeThreadId: string | undefined) {
  if (typeof args.path !== "string" || args.revision !== undefined || args.offset !== undefined)
    throw new Error("Write to a relative path in the current checkout.");
  const path = relativePath(args.path);
  if (!path || path.split("/").some(part => part.startsWith(".")))
    throw new Error("Choose an ordinary project file.");
  const root = realpathSync(authorizedProject(store, projectId).workspaceRoot);
  const target = join(root, path);
  const parent = dirname(target);
  if (realpathSync(parent) !== parent) throw new Error("Choose a project directory without symlinks.");
  for (let directory = parent; directory !== root; directory = dirname(directory)) {
    if (lstatSync(join(directory, ".git"), { throwIfNoEntry: false }))
      throw new Error("Choose a file in this project's own checkout.");
  }
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error("Choose a regular file.");

  if (args.action === "delete") {
    if (args.text !== undefined || args.generatedImage !== undefined)
      throw new Error("Delete takes only a file path.");
    if (existing) unlinkSync(target);
    return { path, deleted: Boolean(existing) };
  }
  let bytes: Buffer;
  if (typeof args.text === "string" && args.generatedImage === undefined) {
    if (Buffer.byteLength(args.text) > 1024 * 1024) throw new Error("Text exceeds 1 MiB.");
    bytes = Buffer.from(args.text);
  } else if (typeof args.generatedImage === "string" && args.text === undefined) {
    const source = realpathSync(args.generatedImage);
    if (!nativeThreadId || !/^[A-Za-z0-9_-]+$/.test(nativeThreadId) ||
        dirname(source) !== resolve(homedir(), ".codex/generated_images", nativeThreadId) ||
        !/^\.(png|jpg|jpeg|webp)$/i.test(extname(source)) ||
        extname(source).toLowerCase() !== extname(target).toLowerCase())
      throw new Error("Choose this session's generated image and preserve its file type.");
    const info = lstatSync(source);
    if (!info.isFile() || info.size > 40 * 1024 * 1024) throw new Error("Choose an image up to 40 MiB.");
    bytes = readFileSync(source);
  } else throw new Error("Supply either text or a generatedImage path.");

  const temporary = join(parent, ".tot-edit-" + randomUUID());
  const fd = openSync(temporary, "wx", existing ? 0o600 : 0o666);
  try {
    try {
      writeFileSync(fd, bytes);
      if (existing) fchmodSync(fd, existing.mode & 0o777);
    } finally { closeSync(fd); }
    renameSync(temporary, target);
  } finally {
    if (lstatSync(temporary, { throwIfNoEntry: false })) unlinkSync(temporary);
  }
  return { path, bytesWritten: bytes.length };
}
