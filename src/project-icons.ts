import { readFileSync, realpathSync, statSync } from "node:fs";
import { extname, sep } from "node:path";
import { localWorkerConnection } from "./provider/host-source.ts";
import type { Store } from "./store.ts";

// Only T3's exact project favicon is addressable; clients never supply a file path.
export function projectIcon(store: Store, projectId: string | null) {
  const connection = store.get("connection");
  if (
    !localWorkerConnection(connection) ||
    store.get("discovery")?.environmentId !== connection.environmentId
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
    return { bytes: readFileSync(file), type };
  } catch {
    return null;
  }
}
