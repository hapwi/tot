import type { ChatMethods } from "./shared/chat-contracts.ts";

type Config = ChatMethods["server.getConfig"]["output"];
export function hostUpdatePolicy(config: Config) {
  return {
    available: config.environment.capabilities.threadRestartContinuation === true,
    enabled: config.settings.continueThreadsAfterServerUpdate === true,
    // A global preference must not erase a project's explicit opt-out.
    pausedProjects: Object.values(config.settings.projectSettingsOverrides ?? {}).filter(
      (settings) => settings.continueThreadsAfterServerUpdate === false,
    ).length,
  };
}
