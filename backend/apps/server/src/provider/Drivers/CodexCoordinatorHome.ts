import * as os from "node:os";
import * as path from "node:path";
import { prepareIsolatedProviderHome } from "@t3tools/provider-core/server/isolatedProviderHome";

function resolveSharedHome(configured: string | undefined): string {
  const value = configured?.trim();
  if (!value) return path.join(os.homedir(), ".codex");
  return path.resolve(value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : value);
}

/**
 * Gives Tot's coordinator its own CODEX_HOME so it runs as its own harness. Codex has no switch for
 * its global AGENTS.md, config.toml, skills, plugins or memories, so isolation is by home folder:
 * only the login and the rollout folders that let an existing Tot conversation resume are linked.
 * Project threads keep the user's Codex home unchanged.
 */
export function prepareCodexCoordinatorHome(input: {
  readonly coordinatorHome: string;
  readonly sharedHome: string | undefined;
}): string {
  return prepareIsolatedProviderHome({
    isolatedHome: input.coordinatorHome,
    sharedHome: resolveSharedHome(input.sharedHome),
    linked: ["auth.json", "sessions", "archived_sessions"],
    sharedDirectories: ["sessions", "archived_sessions"],
    loginFiles: ["auth.json"],
  });
}
