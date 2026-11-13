// @effect-diagnostics nodeBuiltinImport:off - native extension settings are read and atomically rewritten synchronously while building provider launch settings.
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { parse, stringify } from "smol-toml";

// These integrations control the separate T3 application. Tot supplies its own browser and
// orchestration tools, even when the same provider login is used in both applications.
export const isExternalT3Extension = (id: string): boolean =>
  /^(t3|t3-code|t3code|t3_code)(@|$)/i.test(id);

export function readNativeExtensionFile(file: string): string | undefined {
  try {
    if (fs.statSync(file).size > 2 * 1024 * 1024) throw new Error("size limit");
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("Could not read provider extension settings. Check the provider profile on the Tot host.");
  }
}

export function nativeExtensionTable(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

export function readNativeExtensionConfig(file: string): Record<string, unknown> {
  const source = readNativeExtensionFile(file);
  if (source === undefined) return {};
  try { return parse(source); }
  catch { throw new Error("Provider extension settings contain invalid TOML. Fix the provider profile on the Tot host."); }
}

/** Copy only extension preferences, never instructions, model routes or permission settings.
 * The native profile remains authoritative; disabled entries and per-tool approvals survive.
 * Values may include secrets, so the private derived config is never logged or sent to clients.
 */
export function syncNativeExtensionConfig(input: {
  sharedHome: string;
  isolatedHome: string;
  tables: readonly string[];
  featureFlags?: readonly string[];
}): { customConfig: boolean } {
  if (path.resolve(input.sharedHome) === path.resolve(input.isolatedHome))
    throw new Error("Tot's isolated provider home must differ from the user's.");
  if (fs.existsSync(input.sharedHome) && fs.existsSync(input.isolatedHome) &&
    fs.realpathSync(input.sharedHome) === fs.realpathSync(input.isolatedHome))
    throw new Error("Tot's isolated provider home must differ from the user's.");
  const file = path.join(input.isolatedHome, "config.toml");
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error("Tot's extension config must not link to the provider's personal config.");
  const source = readNativeExtensionConfig(path.join(input.sharedHome, "config.toml"));
  const local = readNativeExtensionConfig(file);
  const flags = new Set(input.featureFlags);
  const tables = new Set(input.tables);
  const features = { ...nativeExtensionTable(local.features) };
  const customConfig = Object.keys(local).some(key => key !== "features" && !tables.has(key)) ||
    Object.keys(features).some(key => !flags.has(key));
  for (const key of input.tables) {
    delete local[key];
    if (source[key] !== undefined) local[key] = source[key];
  }
  for (const key of ["plugins", "apps", "mcp_servers"]) {
    if (!tables.has(key) || local[key] === undefined) continue;
    const entries = { ...nativeExtensionTable(local[key]) };
    for (const id of Object.keys(entries)) {
      if (!isExternalT3Extension(id)) continue;
      if (key === "mcp_servers") delete entries[id];
      else entries[id] = { ...nativeExtensionTable(entries[id]), enabled: false };
    }
    local[key] = entries;
  }
  const sourceFeatures = nativeExtensionTable(source.features);
  for (const flag of flags) {
    delete features[flag];
    if (typeof sourceFeatures[flag] === "boolean") features[flag] = sourceFeatures[flag];
  }
  if (Object.keys(features).length) local.features = features;
  else delete local.features;
  const content = stringify(local);
  if (readNativeExtensionFile(file) !== content && (content || fs.existsSync(file))) {
    fs.mkdirSync(input.isolatedHome, { recursive: true, mode: 0o700 });
    const staged = `${file}.tot-${randomUUID()}`;
    try {
      fs.writeFileSync(staged, content, { mode: 0o600 });
      fs.renameSync(staged, file);
    } finally { fs.rmSync(staged, { force: true }); }
  }
  if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
  return { customConfig };
}
