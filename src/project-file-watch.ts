import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";

const MAX_BYTES = 256 * 1024;
const CHECK_TIMEOUT_MS = 2_000;
let outstanding = 0;
export const MAX_WATCH_PATHS = 8;
export type FileWatchBaseline = (string | null)[];

export function projectWatchPath(path: unknown): path is string {
  // oxlint-disable-next-line no-control-regex -- Explicitly filter control bytes.
  return typeof path === "string" && path.length <= 300 && !/[\\:*?[\]\x00-\x1f]/.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}

async function regularFile(root: string, path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (await realpath(root) !== root) throw new Error("The registered project folder is no longer canonical.");
  let target = root;
  const segments = path.split("/");
  for (const [index, segment] of segments.entries()) {
    signal.throwIfAborted();
    target = join(target, segment);
    const info = await lstat(target, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!info) return null;
    if (index < segments.length - 1 ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n)
      throw new Error("Watch paths must be ordinary project files, without symlinks or hard links.");
    if (index === segments.length - 1) return info;
  }
  return null;
}

async function sample(workspaceRoot: string, paths: string[], signal: AbortSignal): Promise<FileWatchBaseline> {
  const root = resolve(workspaceRoot);
  const baseline: FileWatchBaseline = [];
  for (const path of paths) {
    if (!projectWatchPath(path)) throw new Error("Choose a project-relative watch path.");
    const initial = await regularFile(root, path, signal);
    if (!initial) {
      baseline.push(null);
      continue;
    }
    if (initial.size > MAX_BYTES) throw new Error("A watched file exceeds 256 KiB.");
    signal.throwIfAborted();
    const file = await open(join(root, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      signal.throwIfAborted();
      const opened = await file.stat({ bigint: true });
      const same = (stat: typeof opened | null) => stat && stat.dev === opened.dev && stat.ino === opened.ino &&
        stat.size === opened.size && stat.mtimeNs === opened.mtimeNs && stat.ctimeNs === opened.ctimeNs;
      if (!opened.isFile() || !same(initial) || !same(await regularFile(root, path, signal)))
        throw new Error("A watched file changed while it was being opened.");
      const buffer = Buffer.alloc(Number(opened.size));
      let offset = 0;
      while (offset < buffer.length) {
        signal.throwIfAborted();
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      signal.throwIfAborted();
      if (offset !== buffer.length || !same(await file.stat({ bigint: true })) || !same(await regularFile(root, path, signal)))
        throw new Error("A watched file changed while it was being read.");
      baseline.push(createHash("sha256").update(buffer).digest("hex"));
    } finally {
      await file.close();
    }
  }
  return baseline;
}

export async function readProjectFileWatch(workspaceRoot: string, paths: string[]) {
  if (paths.length < 1 || paths.length > MAX_WATCH_PATHS) throw new Error("Choose 1 to 8 watch paths.");
  if (outstanding >= 2) throw new Error("Earlier file checks are still waiting on the filesystem.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("The project file check timed out.")), CHECK_TIMEOUT_MS).unref();
  outstanding += 1;
  try {
    return await Promise.race([
      sample(workspaceRoot, paths, controller.signal).finally(() => { outstanding -= 1; }),
      new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true })),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
