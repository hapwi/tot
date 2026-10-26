import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

export type PluginPresentation = { name?: string; description?: string; icon?: string };
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown, limit: number) =>
  typeof value === "string"
    ? value
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .trim()
        .slice(0, limit)
    : "";

export function nativeIconUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      /^(localhost|.*\.local|.*\.internal|\[.*\]|[\d.]+)$/i.test(url.hostname)
    )
      return;
    return url.href;
  } catch {
    return;
  }
}
export function pluginPresentation(value: unknown): PluginPresentation {
  const row = object(value),
    ui = object(row.interface);
  const name = text(ui.displayName ?? row.displayName ?? row.name, 160);
  const description = text(ui.shortDescription ?? row.description, 1000);
  const icon = nativeIconUrl(ui.logo ?? ui.composerIcon ?? row.icon);
  return {
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    ...(icon ? { icon } : {}),
  };
}

async function boundedFile(root: string, path: string, limit: number) {
  const base = await realpath(root),
    file = await realpath(resolve(base, path));
  const rel = relative(base, file);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../")) return null;
  const info = await stat(file);
  if (!info.isFile() || info.size > limit) return null;
  const data = await readFile(file);
  return data.length <= limit ? data : null;
}
export async function nativePluginJson(
  root: string,
  path: string,
): Promise<Record<string, unknown>> {
  try {
    const data = await boundedFile(root, path, 1024 * 1024);
    return data ? object(JSON.parse(data.toString("utf8"))) : {};
  } catch {
    return {};
  }
}

/** Read presentation only from native-declared package roots. Never return local paths or raw manifests. */
export async function packagePresentation(root: string): Promise<PluginPresentation> {
  const manifest = await nativePluginJson(root, ".codex-plugin/plugin.json");
  const data = Object.keys(manifest).length
    ? manifest
    : await nativePluginJson(root, ".claude-plugin/plugin.json");
  const result = pluginPresentation(data),
    ui = object(data.interface);
  const icon = ui.logo ?? ui.composerIcon;
  if (!result.icon && typeof icon === "string" && icon.startsWith("./")) {
    try {
      const bytes = await boundedFile(root, icon, 128 * 1024);
      const mime = bytes?.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        ? "image/png"
        : bytes?.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
          ? "image/jpeg"
          : bytes?.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"
            ? "image/webp"
            : null;
      if (mime && bytes) result.icon = `data:${mime};base64,${bytes.toString("base64")}`;
    } catch {
      /* A missing or unsafe brand asset leaves the existing fallback. */
    }
  }
  return result;
}

export async function marketplacePresentation(root: string, names?: Set<string>) {
  let catalog = await nativePluginJson(root, ".agents/plugins/marketplace.json");
  if (!Array.isArray(catalog.plugins))
    catalog = await nativePluginJson(root, ".claude-plugin/marketplace.json");
  const rows = Array.isArray(catalog.plugins) ? catalog.plugins : [];
  const result = new Map<string, PluginPresentation>();
  for (const value of rows.slice(0, 2000)) {
    const row = object(value),
      source = object(row.source);
    const name = text(row.name, 200);
    if (!name || (names && !names.has(name))) continue;
    const path =
      typeof row.source === "string" ? row.source : source.source === "local" ? source.path : null;
    let presentation = pluginPresentation(row);
    if (typeof path === "string" && path.startsWith("./")) {
      try {
        const base = await realpath(root),
          packageRoot = await realpath(join(base, path));
        const rel = relative(base, packageRoot);
        if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith("../"))
          presentation = { ...presentation, ...(await packagePresentation(packageRoot)) };
      } catch {
        /* Remote/unavailable packages retain native catalog presentation. */
      }
    }
    result.set(name, presentation);
  }
  return result;
}
