// @effect-diagnostics nodeBuiltinImport:off - resolves the Claude profile path for a synchronous settings read.
import * as os from "node:os";
import * as path from "node:path";
import type { Settings } from "@anthropic-ai/claude-agent-sdk";
import {
  isExternalT3Extension, nativeExtensionTable, readNativeExtensionFile,
} from "@t3tools/provider-core/server/nativeExtensions";

/** Native plugin IDs/configuration stay in Claude's profile, including native credential lookup.
 * Do not load its unrelated CLAUDE.md, hooks, permissions, model or environment settings.
 * Claude resolves the active installed version and scope itself, rather than scanning its cache.
 */
export function claudeNativeExtensionSettings(environment: NodeJS.ProcessEnv = process.env) {
  const home = environment.CLAUDE_CONFIG_DIR || path.join(environment.HOME || os.homedir(), ".claude");
  const source = readNativeExtensionFile(path.join(home, "settings.json"));
  let settings: Record<string, unknown> = {};
  try { settings = nativeExtensionTable(source === undefined ? {} : JSON.parse(source)); }
  catch { throw new Error("Claude extension settings contain invalid JSON. Fix the provider profile on the Tot host."); }
  const enabledPlugins = { ...nativeExtensionTable(settings.enabledPlugins) };
  for (const id of Object.keys(enabledPlugins)) {
    if (isExternalT3Extension(id)) enabledPlugins[id] = false;
  }
  return {
    enabledPlugins: enabledPlugins as NonNullable<Settings["enabledPlugins"]>,
    pluginConfigs: nativeExtensionTable(settings.pluginConfigs) as NonNullable<Settings["pluginConfigs"]>,
    ...(typeof settings.disableAllHooks === "boolean" ? { disableAllHooks: settings.disableAllHooks } : {}),
  };
}

export function redactClaudeExtensionSettings<T>(settings: T): T {
  if (typeof settings !== "object" || settings === null) return settings;
  // Plugin options can contain service credentials. Keep them out of protocol logs.
  const { pluginConfigs: _private, ...safe } = settings as Record<string, unknown>;
  return safe as T;
}
