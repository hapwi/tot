import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { localWorkerConnection } from "./provider/host-source.ts";
import type { Store } from "./store.ts";

const imageTypes: Record<string, string> = {
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};
// Match the backend's common in-repository candidates when its cached path is absent or unusable.
const candidates = [
  "favicon",
  "public/favicon",
  "app/favicon",
  "app/icon",
  "src/favicon",
  "src/app/favicon",
  "src/app/icon",
  "assets/icon",
  "assets/logo",
  ".idea/icon",
].flatMap((stem) => [".svg", ".ico", ".png"].map((extension) => stem + extension));

export function safeIcon(root: string, candidate: string) {
  try {
    const file = realpathSync(resolve(root, candidate));
    const child = relative(root, file);
    const type = imageTypes[extname(file).toLowerCase()];
    if (!child || child === ".." || child.startsWith(".." + sep) || isAbsolute(child) || !type)
      return null;
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return null;
    const version = createHash("sha256")
      .update(JSON.stringify([file, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]))
      .digest("hex")
      .slice(0, 24);
    return { file, type, version };
  } catch {
    return null;
  }
}

// Plugin projects can publish their artwork under a project-specific filename.
function pluginIcon(root: string) {
  try {
    const manifest = resolve(root, "plugin.json");
    const stat = lstatSync(manifest);
    if (!stat.isFile() || stat.size > 256 * 1024) return null;
    const ui = JSON.parse(readFileSync(manifest, "utf8"))?.extensions?.["com.openai"]?.interface;
    for (const path of [ui?.composerIcon, ui?.logo]) {
      if (typeof path !== "string" || isAbsolute(path)) continue;
      const icon = safeIcon(root, path);
      if (icon) return icon;
    }
  } catch {
    // Missing or malformed optional project metadata falls back to conventional names.
  }
  return null;
}

// Only registered host-local projects and images inside their real checkout are addressable.
function iconSource(store: Store, projectId: string | null, environmentId?: string) {
  const connection = store.get("connection");
  if (
    !localWorkerConnection(connection) ||
    store.get("discovery")?.environmentId !== connection.environmentId ||
    (environmentId && environmentId !== connection.environmentId)
  )
    return null;
  const project = store.get("discovery")?.projects.find((project) => project.id === projectId);
  if (!project?.workspaceRoot) return null;
  try {
    const root = realpathSync(project.workspaceRoot);
    const chosen = project.faviconPath && safeIcon(root, project.faviconPath);
    if (chosen) return chosen;
    const declared = pluginIcon(root);
    if (declared) return declared;
    for (const name of candidates) {
      const icon = safeIcon(root, name);
      if (icon) return icon;
    }
    return null;
  } catch {
    return null;
  }
}

export function projectIconMetadata(store: Store, projectId: string, environmentId?: string) {
  const icon = iconSource(store, projectId, environmentId);
  return { faviconPath: icon?.file ?? null, faviconVersion: icon?.version ?? null };
}

export function projectIconVersion(store: Store, projectId: string, environmentId?: string) {
  return projectIconMetadata(store, projectId, environmentId).faviconVersion;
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
