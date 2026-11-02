export type ExtensionKind = "app" | "plugin" | "mcp" | "skill";
export type ExtensionAction = "install" | "remove" | "enable" | "disable" | "update";
export type ExtensionScope = "user" | "project" | "local" | "managed" | "session" | "unknown";
export type ExtensionState = "available" | "installed" | "configured" | "disabled" | "error";
export type ExtensionCapability = {
  kind: ExtensionKind;
  support: "manage" | "read-only" | "manual" | "unsupported";
  actions: ExtensionAction[];
  detail: string;
  docs: string;
};
export type ProviderExtension = {
  id: string;
  name?: string;
  description?: string;
  icon?: string;
  /** The provider's own category for the app, such as "Productivity". */
  category?: string;
  developer?: string;
  /** The provider's catalog lists it as featured. */
  featured?: boolean;
  setupRequired?: boolean;
  /** Observed in Codex’s committed tool snapshot, not a claim about this conversation. */
  runtimeCallable?: boolean;
  kind: ExtensionKind;
  scope: ExtensionScope;
  state: ExtensionState;
  version: string | null;
  actions: ExtensionAction[];
};
export type PluginManagerView = {
  instanceId: string;
  driver: string;
  version: string | null;
  profile: string;
  profileKey: string;
  scope: "user";
  capabilities: ExtensionCapability[];
  entries: ProviderExtension[];
  notice: string;
  warnings?: string[];
  discovery: boolean;
};
export type ExtensionRequest = {
  instanceId: string;
  kind: ExtensionKind;
  action: ExtensionAction;
  id: string;
  scope: "user";
  profileKey: string;
  url?: string;
};
export type ExtensionResult = {
  outcome: "confirmed" | "unconfirmed";
  message: string;
  view: PluginManagerView | null;
};

export type PluginSetup = {
  state: "required" | "unverified" | "unavailable";
  detail: string;
  links: { label: string; url: string }[];
  instructions: string[];
  sessionNotice: string;
};
export type PluginSessionRefresh = {
  status: "queued" | "unsupported" | "unavailable";
  message: string;
};

export type PluginDetail = {
  id: string;
  name: string;
  description: string | null;
  longDescription: string | null;
  developer: string | null;
  category: string | null;
  capabilities: string[];
  prompts: string[];
  icon: string | null;
  brandColor: string | null;
  website: string | null;
  privacy: string | null;
  terms: string | null;
  version: string | null;
  installed: boolean;
  apps: { name: string; description: string | null }[];
  skills: { name: string; description: string | null }[];
  mcpServers: string[];
  setup: PluginSetup;
  warning: string | null;
};
