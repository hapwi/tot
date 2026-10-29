export type ExtensionKind = "plugin" | "mcp" | "skill";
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
  discovery: boolean;
};
export type ExtensionRequest = {
  instanceId: string;
  kind: ExtensionKind;
  action: ExtensionAction;
  id: string;
  scope: "user";
  reviewed: true;
  profileKey: string;
  url?: string;
};
export type ExtensionResult = {
  outcome: "confirmed" | "unconfirmed";
  message: string;
  view: PluginManagerView | null;
};
