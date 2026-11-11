import * as os from "node:os";
import * as path from "node:path";
import { prepareIsolatedProviderHome } from "@t3tools/provider-core/server/isolatedProviderHome";
import { syncNativeExtensionConfig } from "@t3tools/provider-core/server/nativeExtensions";

function resolveSharedHome(configured: string | undefined): string {
  const value = configured?.trim();
  if (!value) return path.join(os.homedir(), ".codex");
  return path.resolve(value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : value);
}

/**
 * Gives Tot's coordinator its own CODEX_HOME so it runs as its own harness. Codex has no switch for
 * its global AGENTS.md, config.toml, skills, plugins or memories, so isolation is by home folder:
 * login, rollouts and native plugin packages are shared. Only extension settings are copied;
 * personal instructions, model routes and permission policy stay isolated.
 * Project threads keep the user's Codex home unchanged.
 */
export function prepareCodexCoordinatorHome(input: {
  readonly coordinatorHome: string;
  readonly sharedHome: string | undefined;
}): { home: string; customConfig: boolean } {
  const sharedHome = resolveSharedHome(input.sharedHome);
  const home = prepareIsolatedProviderHome({
    isolatedHome: input.coordinatorHome,
    sharedHome,
    linked: ["auth.json", "sessions", "archived_sessions", "plugins", "requirements.toml", "managed_config.toml"],
    sharedDirectories: ["sessions", "archived_sessions", "plugins"],
    loginFiles: ["auth.json"],
    migrateDirectories: ["plugins"],
  });
  return { home, ...syncNativeExtensionConfig({
    sharedHome, isolatedHome: home,
    tables: ["plugins", "apps", "marketplaces", "mcp_servers", "mcp_oauth_credentials_store"],
    featureFlags: ["apps", "plugins", "remote_plugin"],
  }) };
}
