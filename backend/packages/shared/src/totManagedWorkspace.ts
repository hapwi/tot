import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import {
  basename,
  isAbsolute,
  resolve,
  dirname,
  join,
  relative as relativePath,
  sep,
} from "node:path";

/** Native delegation and the host independently derive the project's private workspace root. */
export function managedWorkspaceRoot(secretFile: string, projectId: string) {
  return join(
    dirname(secretFile),
    "project-workspaces",
    createHash("sha256").update(projectId).digest("hex"),
  );
}

/** The backend allocates these paths. User-supplied names never opt a session out of restrictions. */
export function isManagedWorkspace(
  cwd?: string | null,
  secretFile = process.env.TOT_CHAT_GATEWAY_SECRET_FILE,
) {
  if (!cwd || !secretFile) return false;
  const relative = relativePath(join(dirname(secretFile), "project-workspaces"), cwd);
  return /^[0-9a-f]{64}\/[0-9a-f]{64}$/.test(relative.split(sep).join("/"));
}

/** Resolve existing ancestors, including symlinks, before allocating any workspace directories. */
export function assertSeparateManagedWorkspace(source: string, destination: string) {
  const canonical = (path: string): string =>
    lstatSync(path, { throwIfNoEntry: false })
      ? realpathSync(path)
      : join(canonical(dirname(path)), basename(path));
  const root = realpathSync(source);
  const workspace = canonical(resolve(destination));
  const contains = (a: string, b: string) => {
    const path = relativePath(a, b);
    return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
  };
  if (contains(root, workspace) || contains(workspace, root))
    throw new Error("Configure the managed workspace outside the registered project.");
}
