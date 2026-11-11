import type { PluginSetup } from "./shared/provider-plugins.ts";
import type { CodexPluginDetail } from "./codex-app-server.ts";

export const SESSION_PLUGIN_NOTICE =
  "After setup, refresh conversation tools and send a read-only access check here. Codex applies the refresh on this conversation's next turn, without a new chat. Supported Claude runtimes reload plugins in the existing conversation. Other providers may require their native refresh flow. A queued refresh or metadata listing does not confirm authentication or successful access.";

// Setup opens the provider's connection form. Tot never accepts connector passwords or tokens.
export function codexSetupUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "chatgpt.com" ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !url.pathname.startsWith("/apps/")
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

export function pluginSetup(input: {
  id: string;
  installed: boolean;
  authPolicy?: string;
  apps: CodexPluginDetail["apps"];
  unavailable: boolean;
}): PluginSetup {
  const icloud =
    input.id === "icloud-calendar@openai-curated-remote" ||
    input.apps.some((app) => app.id === "connector_6a99cb684648819088fe4d6a0e373614");
  const links = input.apps.flatMap((app) => {
    const url = codexSetupUrl(app.installUrl);
    return url ? [{ label: `Set up ${app.name}`, url }] : [];
  });
  if (icloud) {
    if (!links.length)
      links.push({
        label: "Set up iCloud Calendar",
        url: "https://chatgpt.com/apps/icloud-calendar/connector_6a99cb684648819088fe4d6a0e373614",
      });
    links.push({
      label: "iCloud connection guide",
      url: "https://help.openai.com/en/articles/20001494-connecting-and-managing-app-accounts-in-chatgpt",
    });
    links.push({
      label: "Apple app-specific passwords",
      url: "https://support.apple.com/en-us/102654",
    });
  }
  const required = input.authPolicy === "ON_INSTALL";
  return {
    state: input.unavailable ? "unavailable" : required ? "required" : "unverified",
    detail: input.unavailable
      ? "Setup information could not be loaded. Retry, or open the plugin in your provider to complete its configuration and sign-in."
      : required
        ? `This plugin requires provider setup. ${input.installed ? "The package is installed." : "Add the package first."} Tot has not verified account access.`
        : "Complete any configuration, account sign-in and tool approvals in the provider. Tot has not verified service access.",
    links,
    instructions: icloud
      ? [
          "Open the iCloud Calendar connection form using the setup link. Use the same ChatGPT account and workspace as this Codex provider.",
          "Enter your primary Apple Account email and an Apple app-specific password in that form. Your iCloud Mail address may be different. Never enter your regular Apple password or share a password in chat.",
          "Complete the provider's access approval, then return here. To check access, ask Tot to list calendars without changing any events.",
        ]
      : [
          "Use the provider's setup flow for required configuration and permissions. Keep credentials in that flow, never in chat.",
        ],
    sessionNotice: SESSION_PLUGIN_NOTICE,
  };
}
