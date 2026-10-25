import { readFileSync, realpathSync, statSync } from "node:fs";
import { extname, sep } from "node:path";
import { createHash } from "node:crypto";
import { localWorkerConnection } from "./provider/host-source.ts";
import type { Store } from "./store.ts";

// Only T3's exact project favicon is addressable; clients never supply a file path.
function iconSource(store: Store, projectId: string | null, environmentId?: string) {
  const connection = store.get("connection");
  if (
    !localWorkerConnection(connection) ||
    store.get("discovery")?.environmentId !== connection.environmentId ||
    (environmentId && environmentId !== connection.environmentId)
  )
    return null;
  const project = store.get("discovery")?.projects.find((project) => project.id === projectId);
  if (!project?.faviconPath || !project.workspaceRoot) return null;
  try {
    const root = realpathSync(project.workspaceRoot);
    const file = realpathSync(project.faviconPath);
    const types: Record<string, string> = {
      ".ico": "image/x-icon",
      ".png": "image/png",
      ".svg": "image/svg+xml",
      ".webp": "image/webp",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
    };
    const type = types[extname(file).toLowerCase()];
    const stat = statSync(file);
    if (!file.startsWith(root + sep) || !type || !stat.isFile() || stat.size > 8 * 1024 * 1024)
      return null;
    const version = createHash("sha256")
      .update(JSON.stringify([file, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]))
      .digest("hex")
      .slice(0, 24);
    return { file, type, version };
  } catch {
    return null;
  }
}

export function projectIconVersion(store: Store, projectId: string, environmentId?: string) {
  return iconSource(store, projectId, environmentId)?.version ?? null;
}

export function projectIcon(
  store: Store,
  projectId: string | null,
  environmentId?: string,
  version?: string,
) {
  const icon = iconSource(store, projectId, environmentId);
  if (!icon || (version && version !== icon.version)) return null;
  try {
    const bytes = readFileSync(icon.file);
    // Never cache changed bytes under the version from before the read.
    if (iconSource(store, projectId, environmentId)?.version !== icon.version) return null;
    return { bytes, type: icon.type, version: icon.version };
  } catch {
    return null;
  }
}
