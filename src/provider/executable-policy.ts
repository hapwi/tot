import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { homedir } from "node:os";
import type { ProviderConfiguration } from "../shared/settings.ts";

export type ExecutablePolicy = { mode: "automatic" | "pinned"; launcher: string };

/** Preserve the launcher, rather than freezing its current version-specific destination. */
export function automaticLauncher(
  command: string,
  home = homedir(),
  path = process.env.PATH ?? "",
) {
  for (const candidate of [
    join(home, ".local/bin", command),
    ...path
      .split(delimiter)
      .filter(Boolean)
      .map((p) => join(p, command)),
  ]) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      /* Try the next host launcher. */
    }
  }
  return command;
}

/** Only the recorded implicit-default bootstrap proves that this absolute path was not a pin. */
export function bootstrapDiscovery(
  original: ProviderConfiguration | null,
  handoff: { providerId?: string; source?: string; executableSha256?: string } | null,
  instanceId: string,
  config: Record<string, unknown>,
  policy: ExecutablePolicy | null,
): boolean {
  return (
    !policy &&
    original?.source.kind === "t3-public-settings" &&
    original.source.settingsMode === "implicit-default" &&
    original.source.providerInstanceId === instanceId &&
    handoff?.source === "existing-Tot-authorized-CLI-profile" &&
    handoff.providerId === instanceId &&
    handoff.executableSha256 === original.executableSha256 &&
    config.binaryPath === original.executable &&
    config.homePath === original.home &&
    JSON.stringify(config.customModels ?? []) === JSON.stringify(original.customModels) &&
    config.launchArgs ===
      original.launchArgv.map((arg) => `'${arg.replaceAll("'", "'\\''")}'`).join(" ")
  );
}
