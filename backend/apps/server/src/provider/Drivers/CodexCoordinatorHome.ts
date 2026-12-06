// @effect-diagnostics nodeBuiltinImport:off - resolves home directories and joins paths; file work goes through the shared home helper.
import { createHash } from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";
import { prepareIsolatedProviderHome } from "@t3tools/provider-core/server/isolatedProviderHome";
import { syncNativeExtensionConfig } from "@t3tools/provider-core/server/nativeExtensions";

/** Codex's thread index and history databases, which are versioned by name. */
export const CODEX_SESSION_INDEX = /^(?:state|thread_history)_\d+\.sqlite$/;

function resolveSharedHome(configured: string | undefined): string {
  const value = configured?.trim();
  if (!value) return path.join(os.homedir(), ".codex");
  return path.resolve(value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : value);
}

/**
 * Gives Tot's coordinator its own CODEX_HOME so it runs as its own harness. Codex has no switch for
 * its global AGENTS.md, config.toml, skills, plugins or memories, so isolation is by home folder:
 * login, rollouts, their index and native plugin packages are shared. Only extension settings are copied;
 * personal instructions, model routes and permission policy stay isolated.
 * Project threads keep the user's Codex home unchanged.
 */
export function prepareCodexCoordinatorHome(input: {
  readonly coordinatorHome: string;
  readonly sharedHome: string | undefined;
  readonly group?: string;
}): { home: string; customConfig: boolean } {
  const sharedHome = resolveSharedHome(input.sharedHome);
  if (input.group) {
    const isolatedHome = path.join(path.dirname(input.coordinatorHome), "group-codex-home");
    const home = prepareIsolatedProviderHome({
      isolatedHome: path.join(isolatedHome, createHash("sha256").update(input.group).digest("hex")),
      sharedHome,
      linked: ["auth.json"],
      loginFiles: ["auth.json"],
    });
    return { home, customConfig: false };
  }
  const home = prepareIsolatedProviderHome({
    isolatedHome: input.coordinatorHome,
    sharedHome,
    linked: ["auth.json", "sessions", "archived_sessions", "plugins", "requirements.toml", "managed_config.toml"],
    sharedDirectories: ["sessions", "archived_sessions", "plugins"],
    loginFiles: ["auth.json"],
    migrateDirectories: ["plugins"],
    // Codex indexes every rollout under sessions into these databases. A private copy had to
    // index the whole shared history again, which held a cold start for 20 seconds or more.
    linkedPatterns: [CODEX_SESSION_INDEX],
  });
  return { home, ...syncNativeExtensionConfig({
    sharedHome, isolatedHome: home,
    tables: ["plugins", "apps", "marketplaces", "mcp_servers", "mcp_oauth_credentials_store"],
    featureFlags: ["apps", "plugins", "remote_plugin"],
  }) };
}
