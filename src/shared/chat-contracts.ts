// Generated from owned Tot Chat RPC schemas by scripts/generate-chat-contracts.ts.
// Upstream 16918b57d6754d6f145e9b6367c825aa31a740da; RPC source SHA256 eb7671c504988a6f4cd136ff411b63bb6bc27c1b0cbceb285df3b2eb6c91c156.
import type { JsonValue } from "./json.ts";
type ChatRecord0 = {
  [key: string]: unknown;
  os: "darwin" | "linux" | "windows" | "unknown";
  arch: "arm64" | "x64" | "other";
  machine?: unknown;
};
type ChatRecord1 = {
  [key: string]: unknown;
  repositoryIdentity?: boolean | null;
  connectionProbe?: boolean;
  attachmentUploads?: boolean;
  questionAttachments?: boolean;
  fileAttachments?: { [key: string]: unknown; maxUploadBytes: number };
  pullRequests?: boolean;
  pullRequestChecks?: boolean;
  inlineMessageContext?: boolean;
  requiredWorktreeBootstrap?: boolean;
  threadSettlement?: boolean;
  threadAutoSettlement?: boolean;
  storageCleanup?: boolean;
  storageCleanupRun?: boolean;
  databaseStorage?: boolean;
  otlpEndpointCheck?: boolean;
  projectWorktreeCleanup?: boolean;
  settledWorktreeCleanup?: boolean;
  worktreesDirectory?: boolean;
  threadAutoSettlementScope?: boolean;
  threadRestartContinuation?: boolean;
  projectSettingsOverrides?: boolean;
  projectProviderInstanceOverrides?: boolean;
  threadSnooze?: boolean;
  environmentThemes?: boolean;
  usageLimitSources?: boolean;
  usagePriceOverrides?: boolean;
  usageModelAliases?: boolean;
  threadPinning?: boolean;
  threadPinReorder?: boolean;
  threadActiveReorder?: boolean;
  threadAutoSettleOptOut?: boolean;
  threadTitleRegeneration?: boolean;
  threadVisitedTracking?: boolean;
  threadPullRequestLinking?: boolean;
  serverResolvedCommandContext?: boolean;
  threadPullRequests?: boolean;
  threadPullRequestWatch?: boolean;
  pullRequestStackActions?: boolean;
  serverSelfUpdate?: "boot-service" | "respawn" | "desktop-managed";
  serverInstallation?: unknown;
  serverSelfUpdateProgress?: boolean;
  serverUpdateThreadContinuation?: boolean;
  agentActivityPublishing?: boolean;
  projectCloneTracking?: boolean;
  environmentIcon?: boolean;
  desktopAppUpdate?: boolean;
  commandOutputStreaming?: boolean;
  serverBrowser?: boolean;
  totProjectWorkers?: boolean;
  totNativeProjectDispatch?: boolean;
  totManagedWorktreeCleanup?: boolean;
  totManagedWorktreeDiscard?: boolean;
  totManagedWorktreeProvenance?: boolean;
  totProjectBotWorktreeCleanup?: boolean;
  totProjectStorageCleanup?: boolean;
  totProjectStorageReview?: boolean;
};
type ChatRecord2 = {
  [key: string]: unknown;
  environmentId: string;
  label: string;
  platform: ChatRecord0;
  serverVersion: string;
  orchestrationProtocolVersion?: number;
  capabilities: ChatRecord1;
};
type ChatRecord3 = {
  [key: string]: unknown;
  policy: "desktop-managed-local" | "loopback-browser" | "remote-reachable" | "unsafe-no-auth";
  bootstrapMethods: Array<"desktop-bootstrap" | "one-time-token">;
  sessionMethods: Array<"browser-session-cookie" | "bearer-access-token" | "dpop-access-token">;
  sessionCookieName: string;
  serverUpdateScope?: "environment:maintain";
};
type ChatRecord4 = {
  [key: string]: unknown;
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  modKey: boolean;
};
type ChatRecord5 = {
  [key: string]: unknown;
  command:
    | "sidebar.toggle"
    | "navigation.back"
    | "navigation.forward"
    | "terminal.toggle"
    | "terminal.split"
    | "terminal.splitVertical"
    | "terminal.new"
    | "terminal.close"
    | "rightPanel.toggle"
    | "rightPanel.new"
    | "threadPanel.toggle"
    | "rightPanel.toggleMaximized"
    | "rightPanel.close"
    | "view.reopenClosed"
    | "pullRequest.copyNumber"
    | "diff.toggle"
    | "preview.toggle"
    | "preview.refresh"
    | "preview.focusUrl"
    | "preview.zoomIn"
    | "preview.zoomOut"
    | "preview.resetZoom"
    | "commandPalette.toggle"
    | "filePicker.toggle"
    | "projectSearch.toggle"
    | "usage.open"
    | "theme.select"
    | "appearance.cycle"
    | "themeEditor.toggle"
    | "composer.stash"
    | "composer.sendAlternate"
    | "composer.sendBackground"
    | "composer.sendAndNewThread"
    | "composer.host"
    | "composer.cycleHost"
    | "composer.effort"
    | "composer.increaseEffort"
    | "composer.decreaseEffort"
    | "composer.mode"
    | "composer.workspace"
    | "composer.previousWorktree"
    | "composer.branch"
    | "chat.new"
    | "chat.newLocal"
    | "chat.newWithoutProject"
    | "chat.find"
    | "editor.openFavorite"
    | "usage.cost"
    | "usage.tokens"
    | "usage.limits"
    | "usage.period.day"
    | "usage.period.week"
    | "usage.period.month"
    | "usage.period.quarter"
    | "modelPicker.toggle"
    | "modelPicker.previousProvider"
    | "modelPicker.nextProvider"
    | "modelPicker.jump.1"
    | "modelPicker.jump.2"
    | "modelPicker.jump.3"
    | "modelPicker.jump.4"
    | "modelPicker.jump.5"
    | "modelPicker.jump.6"
    | "modelPicker.jump.7"
    | "modelPicker.jump.8"
    | "modelPicker.jump.9"
    | "thread.stop"
    | "thread.steerQueuedMessage"
    | "thread.editQueuedMessage"
    | "thread.previous"
    | "thread.next"
    | "thread.copyReference"
    | "thread.settle"
    | "thread.pin"
    | "thread.undo"
    | "thread.jump.1"
    | "thread.jump.2"
    | "thread.jump.3"
    | "thread.jump.4"
    | "thread.jump.5"
    | "thread.jump.6"
    | "thread.jump.7"
    | "thread.jump.8"
    | "thread.jump.9"
    | string;
  shortcut: ChatRecord4;
  whenAst?: ChatOutput0_Union_ | null;
};
type ChatRecord6 = {
  [key: string]: unknown;
  kind: "keybindings.invalid-entry";
  message: string;
  index: number | "Infinity" | "-Infinity" | "NaN";
};
type ChatRecord7 = {
  [key: string]: unknown;
  canAuthenticate: boolean;
  canInstall: boolean;
  documentationUrl?: string;
};
type ChatRecord8 = {
  [key: string]: unknown;
  canList: boolean;
  canLoad: boolean;
  canResume: boolean;
  canDelete?: boolean | null;
};
type ChatRecord9 = {
  [key: string]: unknown;
  elicitationId: string;
  url: string;
  message: string;
  createdAt?: string;
  expiresAt?: string;
};
type ChatRecord10 = {
  [key: string]: unknown;
  status: "authenticated" | "unauthenticated" | "unknown";
  type?: string | null;
  label?: string | null;
  email?: string | null;
  action?: ChatRecord9 | null;
  canLogout?: boolean | null;
  subscriptionSharing?: boolean | null;
  profileId?: string | null;
  workspaceId?: string | null;
};
type ChatRecord11 = {
  [key: string]: unknown;
  id: string;
  label: string;
  description?: string | null;
  isDefault?: boolean | null;
};
type ChatRecord12 = {
  [key: string]: unknown;
  id: string;
  label: string;
  description?: string | null;
  type: "select";
  options: Array<ChatRecord11>;
  currentValue?: string | null;
  promptInjectedValues?: Array<string> | null;
};
type ChatRecord13 = {
  [key: string]: unknown;
  id: string;
  label: string;
  description?: string | null;
  type: "boolean";
  currentValue?: boolean | null;
};
type ChatRecord14 = {
  [key: string]: unknown;
  slug: string;
  name: string;
  shortName?: string | null;
  subProvider?: string | null;
  aliases?: Array<string> | null;
  badge?: "new" | null;
  isCustom: boolean;
  isDefault?: boolean | null;
  isLegacy?: boolean | null;
  capabilities: {
    [key: string]: unknown;
    optionDescriptors?: Array<ChatRecord12 | ChatRecord13> | null;
  } | null;
};
type ChatRecord15 = {
  [key: string]: unknown;
  slug: string;
  name: string;
  badge?: "new" | null;
  minVersion: string;
};
type ChatRecord16 = {
  [key: string]: unknown;
  name: string;
  description?: string | null;
  input?: { [key: string]: unknown; hint: string } | null;
};
type ChatRecord17 = {
  [key: string]: unknown;
  name: string;
  description?: string | null;
  path: string;
  scope?: string | null;
  enabled: boolean;
  displayName?: string | null;
  shortDescription?: string | null;
  userInvocationOnly?: boolean | null;
  userInvocable?: boolean | null;
};
type ChatRecord18 = {
  [key: string]: unknown;
  cwd: string;
  checkedAt: string;
  slashCommands: Array<ChatRecord16>;
  slashCommandsPending?: boolean | null;
  skills: Array<ChatRecord17>;
};
type ChatRecord19 = {
  [key: string]: unknown;
  id: string;
  kind: "session" | "weekly" | "monthly" | "other";
  label: string;
  usedPercent: number | "Infinity" | "-Infinity" | "NaN";
  resetsAt?: string | null;
  windowDurationMins?: number | null;
};
type ChatRecord20 = {
  [key: string]: unknown;
  availableCount: number;
  nextExpiresAt?: string | null;
  nextCreditId?: string | null;
};
type ChatRecord21 = {
  [key: string]: unknown;
  checkedAt: string;
  windows: Array<ChatRecord19 | null>;
  credentialFingerprint?: string | null;
  resetCredits?: ChatRecord20 | null;
  externalUsage?: { [key: string]: unknown; label: string; url: string } | null;
  unavailable?: {
    [key: string]: unknown;
    reason: "unsupported" | "probeFailed";
    message?: string | null;
  } | null;
};
type ChatRecord22 = {
  [key: string]: unknown;
  status: "unknown" | "current" | "behind_latest";
  currentVersion: string | null;
  latestVersion: string | null;
  updateCommand: string | null;
  canUpdate?: boolean | null;
  canInstallVersion?: boolean;
  checkedAt: string | null;
  message: string | null;
};
type ChatRecord23 = {
  [key: string]: unknown;
  status: "unknown" | "supported" | "graceful" | "unsupported" | "broken";
  latestVersionStatus?: "unknown" | "supported" | "graceful" | "unsupported" | "broken";
  message: string | null;
  recommendedVersion: string | null;
  recommendedRange: string | null;
};
type ChatRecord24 = {
  [key: string]: unknown;
  status: "idle" | "queued" | "running" | "succeeded" | "failed" | "unchanged";
  startedAt: string | null;
  finishedAt: string | null;
  message: string | null;
  output: string | null;
};
type ChatRecord25 = {
  [key: string]: unknown;
  instanceId: string;
  driver: string;
  displayName?: string | null;
  accentColor?: string | null;
  iconUrl?: string | null;
  badgeLabel?: string | null;
  continuation?: { [key: string]: unknown; groupKey: string } | null;
  showInteractionModeToggle?: boolean | null;
  reportsContextWindow?: boolean | null;
  supportedRuntimeModes?: Array<
    "approval-required" | "auto-accept-edits" | "auto" | "full-access" | null
  > | null;
  requiresNewThreadForModelChange?: boolean | null;
  supportsConversationRollback?: boolean | null;
  supportsTextGeneration?: boolean | null;
  setup?: ChatRecord7 | null;
  nativeSessions?: ChatRecord8 | null;
  configurableProviders?: boolean | null;
  runtimePaths?: { [key: string]: unknown; homePath: string; shadowHomePath: string | null };
  enabled: boolean;
  installed: boolean;
  version: string | null;
  status: "ready" | "warning" | "error" | "disabled";
  auth: ChatRecord10;
  checkedAt: string;
  message?: string | null;
  availability?: "available" | "unavailable" | null;
  unavailableReason?: string | null;
  models: Array<ChatRecord14>;
  updateRequiredModels?: Array<ChatRecord15>;
  slashCommands?: Array<ChatRecord16> | null;
  skills?: Array<ChatRecord17> | null;
  workspaceSnapshots?: Array<ChatRecord18>;
  usageLimits?: ChatRecord21 | null;
  versionAdvisory?: ChatRecord22;
  compatibilityAdvisory?: ChatRecord23;
  updateState?: ChatRecord24;
};
type ChatRecord26 = {
  [key: string]: unknown;
  logsDirectoryPath: string;
  localTracingEnabled: boolean;
  otlpTracesUrl?: string | null;
  otlpTracesEnabled: boolean;
  otlpMetricsUrl?: string | null;
  otlpMetricsEnabled: boolean;
  otlpLogsUrl?: string | null;
  otlpLogsEnabled?: boolean | null;
};
type ChatRecord27 = {
  [key: string]: unknown;
  hiddenModels?: Array<string> | null;
  modelOrder?: Array<string> | null;
};
type ChatRecord28 = {
  [key: string]: unknown;
  worktreeKeepWhen?: "any-local-files" | "uncommitted-changes" | "tracked-changes" | null;
  worktreeAfterDays: number | null;
  worktreeSettledAfterDays?: (number | null) | null;
  worktreeOnMerge: boolean;
  worktreeOnDelete: boolean;
  worktreeUnchanged: boolean;
};
type ChatRecord29 = {
  [key: string]: unknown;
  worktreeKeepWhen?: "any-local-files" | "uncommitted-changes" | "tracked-changes" | null;
  worktreeAfterDays?: (number | null) | null;
  worktreeSettledAfterDays?: (number | null) | null;
  worktreeOnMerge?: boolean | null;
  worktreeOnDelete?: boolean | null;
  worktreeUnchanged?: boolean | null;
  browserArtifactsAfterDays?: (number | null) | null;
  logsAfterDays?: (number | null) | null;
};
type ChatRecord30 = {
  [key: string]: unknown;
  id: string;
  name: string;
  command: string;
  icon: "play" | "test" | "lint" | "configure" | "build" | "debug";
  runOnWorktreeCreate: boolean;
  runOnSettle?: boolean | null;
  async?: boolean | null;
  previewUrl?: string | null;
  autoOpenPreview?: boolean | null;
};
type ChatRecord31 = {
  [key: string]: unknown;
  provider?: unknown | null;
  instanceId?: unknown | null;
  model: unknown;
  options?: unknown | null;
};
type ChatRecord32 = {
  [key: string]: unknown;
  mode?: "repo_conventions" | "conventional_commits" | "custom" | null;
  customInstructions?: string | null;
  followChangeRequestTemplates?: boolean | null;
};
type ChatRecord33 = {
  [key: string]: unknown;
  worktreeCleanup?:
    | (
        | { [key: string]: unknown; mode: "off" }
        | { [key: string]: unknown; mode: "custom"; rules: ChatRecord28 }
      )
    | null;
  defaultModelSelection?: ChatRecord31 | null;
  defaultRuntimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
  defaultThreadEnvMode?: "local" | "worktree";
  newWorktreesStartFromOrigin?: boolean;
  worktreeSubmodules?: unknown;
  defaultAutoPull?: boolean;
  defaultProjectScripts?: Array<ChatRecord30>;
  enableAgentBrowserAccess?: boolean;
  enableAgentDeviceAccess?: boolean;
  textGenerationModelSelection?: ChatRecord31;
  sourceControlWriterModelSelection?: ChatRecord31 | null;
  reviewGuideModelSelection?: ChatRecord31 | null;
  reviewGuideInstructions?: string;
  sourceControlWritingStyle?: ChatRecord32;
  removeAgentCreditsOnMerge?: boolean;
  branchNamingMode?: "static" | "semantic" | "custom";
  branchNamePrefix?: string;
  branchNameInstructions?: string;
  pullRequestMergeMethod?: "merge" | "squash" | "rebase" | null;
  sidebarAutoSettleOnMerge?: boolean;
  sidebarAutoSettleAfterDays?: (number | "Infinity" | "-Infinity" | "NaN") | null;
  sidebarAutoSettleKeepPullRequests?: boolean;
  continueThreadsAfterServerUpdate?: boolean;
  responseStreamingMode?: "turn" | "paragraph";
  providerInstances?: { [key: string]: { [key: string]: unknown; enabled?: boolean } };
};
type ChatRecord34 = {
  [key: string]: unknown;
  id: string;
  label: string;
  target: string;
  identityFile?: string | null;
  port?: number | null;
};
type ChatRecord35 = {
  [key: string]: unknown;
  automaticGitFetchInterval?: number | "Infinity" | "-Infinity" | "NaN";
  providerHealthRefreshInterval?: number | "Infinity" | "-Infinity" | "NaN";
  hostPowerMonitorActiveInterval?: number | "Infinity" | "-Infinity" | "NaN";
  hostPowerMonitorIdleInterval?: number | "Infinity" | "-Infinity" | "NaN";
  idleClientTtl?: number | "Infinity" | "-Infinity" | "NaN";
  pauseWhenHostLocked?: boolean;
  pauseWhenHostLowPower?: boolean;
  pauseWhenClientLowPower?: boolean;
  pauseWhenOnBattery?: boolean;
};
type ChatRecord36 = {
  [key: string]: unknown;
  schemaVersion?: 1 | null;
  profile?: "balanced" | "performance" | "battery-saver" | "custom" | null;
  baseProfile?: "balanced" | "performance" | "battery-saver";
  overrides?: ChatRecord35 | null;
};
type ChatRecord37 = {
  [key: string]: unknown;
  name: string;
  value?: string | null;
  sensitive?: boolean | null;
  valueRedacted?: boolean;
};
type ChatRecord38 = {
  [key: string]: unknown;
  driver: string;
  displayName?: string | null;
  accentColor?: string | null;
  environment?: Array<ChatRecord37>;
  enabled?: boolean;
  config?: unknown;
};
type ChatRecord39 = {
  [key: string]: unknown;
  otlpTracesUrl?: string | null;
  otlpMetricsUrl?: string | null;
  otlpLogsUrl?: string | null;
};
type ChatRecord40 = {
  [key: string]: unknown;
  kind: "cliproxy";
  label?: string | null;
  url: string;
  managementKey?: string | null;
  enabled?: boolean | null;
};
type ChatRecord41 = {
  [key: string]: unknown;
  inputCostPerMillionTokens: number;
  outputCostPerMillionTokens: number;
  cacheReadCostPerMillionTokens?: number;
  cacheWriteCostPerMillionTokens?: number;
};
type ChatRecord42 = {
  [key: string]: unknown;
  favorites?: (Array<{ [key: string]: unknown; provider: string; model: string }> | null) | null;
  providerModelPreferences?: ({ [key: string]: ChatRecord27 } | null) | null;
  worktreeCleanup?:
    | (
        | (
            | { [key: string]: unknown; mode: "off" }
            | { [key: string]: unknown; mode: "custom"; rules: ChatRecord28 }
          )
        | null
      )
    | null;
  storageCleanup?: ChatRecord29 | null;
  worktreesDirectory?: string | null;
  previousWorktreesDirectories?: Array<string> | null;
  responseStreamingMode?: "turn" | "paragraph" | null;
  enableProviderUpdateChecks?: boolean | null;
  continueThreadsAfterServerUpdate?: boolean | null;
  keepAwakeWhileAgentsWork?: boolean | null;
  enableAgentBrowserAccess?: boolean | null;
  projectAgentBrowserAccessOverrides?: { [key: string]: boolean } | null;
  defaultAutoPull?: boolean | null;
  defaultProjectScripts?: Array<ChatRecord30> | null;
  projectScriptOverrides?: { [key: string]: Array<ChatRecord30> | null } | null;
  projectAutoPullOverrides?: { [key: string]: boolean } | null;
  defaultModelSelection?: (ChatRecord31 | null) | null;
  defaultRuntimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access" | null;
  projectSettingsOverrides?: { [key: string]: ChatRecord33 } | null;
  projectSettingsFolded?: boolean | null;
  enableAgentDeviceAccess?: boolean | null;
  enableDeviceSupport?: boolean | null;
  deviceOnboardingCompleted?: boolean | null;
  deviceHosts?: Array<ChatRecord34> | null;
  sidebarAutoSettleAfterDays?: ((number | "Infinity" | "-Infinity" | "NaN") | null) | null;
  snoozeLimitedThreads?: boolean | null;
  autoResumeLimitedThreads?: boolean | null;
  promptSuggestionsEnabled?: boolean | null;
  sidebarAutoSettleKeepPullRequests?: boolean | null;
  sidebarAutoSettleOnMerge?: boolean | null;
  backgroundActivity?: ChatRecord36 | null;
  automaticGitFetchInterval?: (number | "Infinity" | "-Infinity" | "NaN") | null;
  providerHealthRefreshInterval?: (number | "Infinity" | "-Infinity" | "NaN") | null;
  backgroundActivityProfile?: "balanced" | "performance" | "battery-saver" | null;
  defaultTheme?: string | null;
  defaultThemeSetAt?: string | null;
  environmentIcon?: unknown | null;
  defaultThreadEnvMode?: unknown;
  newWorktreesStartFromOrigin?: boolean | null;
  worktreeSubmodules?: unknown | null;
  addProjectBaseDirectory?: string | null;
  textGenerationModelSelection?: ChatRecord31 | null;
  branchNamingMode?: "static" | "semantic" | "custom" | null;
  branchNamePrefix?: string | null;
  branchNameInstructions?: string | null;
  removeAgentCreditsOnMerge?: boolean | null;
  sourceControlWritingStyle?: ChatRecord32 | null;
  sourceControlWriterModelSelection?: (ChatRecord31 | null) | null;
  reviewGuidesEnabled?: boolean | null;
  reviewGuideModelSelection?: (ChatRecord31 | null) | null;
  reviewGuideInstructions?: string | null;
  pullRequestMergeMethod?: ("merge" | "squash" | "rebase" | null) | null;
  providerInstances?: { [key: string]: ChatRecord38 } | null;
  observability?: ChatRecord39 | null;
  sourceControlHosts?: { [key: string]: { [key: string]: unknown } } | null;
  usageLimitSources?: { [key: string]: ChatRecord40 } | null;
  cursorKeychainUsageEnabled?: boolean | null;
  usagePriceOverrides?: { [key: string]: ChatRecord41 } | null;
  usageModelAliases?: { [key: string]: string } | null;
};
type ChatRecord43 = {
  [key: string]: unknown;
  light?: { [key: string]: unknown } | null;
  dark?: { [key: string]: unknown } | null;
};
type ChatRecord44 = {
  [key: string]: unknown;
  id: string;
  version?: 1 | null;
  name: string;
  appearance: "light" | "dark";
  canvas?: string | null;
  accent?: string | null;
  colors?: { [key: string]: unknown } | null;
  variants?: ChatRecord43 | null;
};
type ChatRecord45 = {
  [key: string]: unknown;
  id: string;
  driver: string;
  email?: string | null;
  plan?: string | null;
  workspaceId?: string | null;
  usageLimits: ChatRecord21;
};
type ChatRecord46 = {
  [key: string]: unknown;
  id: string;
  kind: "cliproxy";
  label: string;
  checkedAt: string;
  accounts: Array<ChatRecord45 | null>;
  error?: string | null;
};
type ChatRecord47 = {
  [key: string]: unknown;
  environment: ChatRecord2;
  auth: ChatRecord3;
  cwd: string;
  keybindingsConfigPath: string;
  keybindings: Array<ChatRecord5 | null>;
  issues: Array<
    | (
        | { [key: string]: unknown; kind: "keybindings.malformed-config"; message: string }
        | ChatRecord6
      )
    | null
  >;
  providers: Array<ChatRecord25 | null>;
  availableEditors: Array<
    | "cursor"
    | "trae"
    | "kiro"
    | "vscode"
    | "vscode-insiders"
    | "vscodium"
    | "zed"
    | "antigravity"
    | "idea"
    | "aqua"
    | "clion"
    | "datagrip"
    | "dataspell"
    | "goland"
    | "phpstorm"
    | "pycharm"
    | "rider"
    | "rubymine"
    | "rustrover"
    | "webstorm"
    | "file-manager"
    | null
  >;
  remoteOpenTargets?: Array<{
    [key: string]: unknown;
    kind: "tailscale" | "mdns";
    host: string;
  } | null>;
  directEndpoints?: Array<{
    [key: string]: unknown;
    kind: "lan" | "tailnet";
    httpBaseUrl: string;
  } | null>;
  observability: ChatRecord26;
  settings: ChatRecord42;
  shellResumeCompletionMarker?: boolean;
  shellRevealInFileManager?: boolean;
  shellRevealInFileManagerKind?: "finder" | "file-explorer" | "files";
  threadResumeCompletionMarker?: boolean;
  threadSnapshotPagination?: boolean;
  reasoningMessages?: boolean;
  threadFind?: boolean;
  threadFindProgressive?: boolean;
  scratchWorkspaceRoot?: string;
  newProjectsRoot?: string;
  environmentThemes?: Array<ChatRecord44> | null;
  usageLimitSources?: Array<ChatRecord46 | null> | null;
};
type ChatRecord48 = {
  [key: string]: unknown;
  instanceId?: string | null;
  cwd?: string | null;
  fresh?: boolean | null;
  refreshModels?: boolean | null;
};
type ChatRecord49 = {
  [key: string]: unknown;
  favorites?: Array<{ [key: string]: unknown; provider: string; model: string }>;
  providerModelPreferences?: { [key: string]: ChatRecord27 };
};
type ChatRecord50 = {
  [key: string]: unknown;
  worktreeKeepWhen?: "any-local-files" | "uncommitted-changes" | "tracked-changes";
  worktreeAfterDays?: number | null;
  worktreeSettledAfterDays?: number | null;
  worktreeOnMerge?: boolean;
  worktreeOnDelete?: boolean;
  worktreeUnchanged?: boolean;
};
type ChatRecord51 = {
  [key: string]: unknown;
  worktreeKeepWhen?: "any-local-files" | "uncommitted-changes" | "tracked-changes";
  worktreeAfterDays?: number | null;
  worktreeSettledAfterDays?: number | null;
  worktreeOnMerge?: boolean;
  worktreeOnDelete?: boolean;
  worktreeUnchanged?: boolean;
  browserArtifactsAfterDays?: number | null;
  logsAfterDays?: number | null;
};
type ChatRecord52 = {
  [key: string]: unknown;
  schemaVersion?: 1;
  profile?: "balanced" | "performance" | "battery-saver" | "custom";
  baseProfile?: "balanced" | "performance" | "battery-saver";
  overrides?: ChatRecord35;
};
type ChatRecord53 = {
  [key: string]: unknown;
  instanceId?: string;
  model?: string;
  options?:
    | Array<{ [key: string]: unknown; id: string; value: string | boolean }>
    | { [key: string]: unknown };
};
type ChatRecord54 = {
  [key: string]: unknown;
  mode?: "repo_conventions" | "conventional_commits" | "custom";
  customInstructions?: string;
  followChangeRequestTemplates?: boolean;
};
type ChatRecord55 = {
  [key: string]: unknown;
  otlpTracesUrl?: string;
  otlpMetricsUrl?: string;
  otlpLogsUrl?: string;
};
type ChatRecord56 = {
  [key: string]: unknown;
  setModelFavorites?: Array<{
    [key: string]: unknown;
    provider: string;
    model: string;
    favorite: boolean;
  }>;
  setModelsHidden?: Array<{
    [key: string]: unknown;
    provider: string;
    model: string;
    hidden: boolean;
  }>;
  setProviderModelOrder?: { [key: string]: unknown; provider: string; modelOrder: Array<string> };
  favorites?: Array<{ [key: string]: unknown; provider: string; model: string }>;
  providerModelPreferences?: { [key: string]: ChatRecord27 };
  migrateModelPreferences?: ChatRecord49;
  worktreeCleanup?:
    | (
        | { [key: string]: unknown; mode: "off" }
        | { [key: string]: unknown; mode: "custom"; rules: ChatRecord50 }
      )
    | null;
  storageCleanup?: ChatRecord51;
  worktreesDirectory?: string;
  responseStreamingMode?: "turn" | "paragraph";
  enableProviderUpdateChecks?: boolean;
  continueThreadsAfterServerUpdate?: boolean;
  keepAwakeWhileAgentsWork?: boolean;
  enableAgentBrowserAccess?: boolean;
  projectAgentBrowserAccessOverrides?: { [key: string]: boolean | null };
  defaultAutoPull?: boolean;
  defaultProjectScripts?: Array<ChatRecord30>;
  projectScriptOverrides?: { [key: string]: Array<ChatRecord30> | null };
  projectAutoPullOverrides?: { [key: string]: boolean | null };
  defaultModelSelection?: ChatRecord31 | null;
  defaultRuntimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
  projectSettingsOverrides?: { [key: string]: ChatRecord33 | null };
  enableAgentDeviceAccess?: boolean;
  enableDeviceSupport?: boolean;
  deviceOnboardingCompleted?: boolean;
  deviceHosts?: Array<ChatRecord34>;
  sidebarAutoSettleAfterDays?: (number | "Infinity" | "-Infinity" | "NaN") | null;
  sidebarAutoSettleKeepPullRequests?: boolean;
  sidebarAutoSettleOnMerge?: boolean;
  autoResumeLimitedThreads?: boolean;
  snoozeLimitedThreads?: boolean;
  promptSuggestionsEnabled?: boolean;
  backgroundActivity?: ChatRecord52;
  automaticGitFetchInterval?: number | "Infinity" | "-Infinity" | "NaN";
  providerHealthRefreshInterval?: number | "Infinity" | "-Infinity" | "NaN";
  backgroundActivityProfile?: "balanced" | "performance" | "battery-saver";
  environmentIcon?:
    | "server"
    | "cloud"
    | "linux"
    | "desktop"
    | "laptop"
    | "mac-mini"
    | "mac-studio"
    | null;
  defaultThreadEnvMode?: "local" | "worktree" | null;
  newWorktreesStartFromOrigin?: boolean;
  worktreeSubmodules?: "recursive" | "top-level" | "none" | null;
  addProjectBaseDirectory?: string;
  textGenerationModelSelection?: ChatRecord53;
  branchNamingMode?: "static" | "semantic" | "custom";
  branchNamePrefix?: string;
  branchNameInstructions?: string;
  removeAgentCreditsOnMerge?: boolean;
  sourceControlWritingStyle?: ChatRecord54;
  sourceControlWriterModelSelection?: ChatRecord31 | null;
  reviewGuidesEnabled?: boolean;
  reviewGuideModelSelection?: ChatRecord31 | null;
  reviewGuideInstructions?: string;
  pullRequestMergeMethod?: "merge" | "squash" | "rebase" | null;
  observability?: ChatRecord55;
  sourceControlHosts?: { [key: string]: { [key: string]: unknown } };
  providerInstances?: { [key: string]: ChatRecord38 };
  usageLimitSources?: { [key: string]: ChatRecord40 | null };
  cursorKeychainUsageEnabled?: boolean;
  usagePriceOverrides?: { [key: string]: ChatRecord41 | null };
  usageModelAliases?: { [key: string]: string | null };
};
type ChatRecord57 = {
  [key: string]: unknown;
  patch: ChatRecord56;
  providerInstanceMutation?:
    | { [key: string]: unknown; operation: "create"; instanceId: string; instance: ChatRecord38 }
    | { [key: string]: unknown; operation: "upsert"; instanceId: string; instance: ChatRecord38 }
    | { [key: string]: unknown; operation: "remove"; instanceId: string };
};
type ChatRecord58 = {
  [key: string]: unknown;
  type: "project.create";
  commandId: string;
  projectId: string;
  title: string;
  workspaceRoot: string;
  createWorkspaceRootIfMissing?: boolean | null;
  defaultModelSelection?: (ChatRecord31 | null) | null;
  scripts?: Array<ChatRecord30> | null;
};
type ChatRecord59 = {
  [key: string]: unknown;
  kind: "lucide";
  name: string;
  color:
    | "gray"
    | "red"
    | "orange"
    | "amber"
    | "yellow"
    | "lime"
    | "green"
    | "emerald"
    | "teal"
    | "cyan"
    | "sky"
    | "blue"
    | "indigo"
    | "violet"
    | "purple"
    | "fuchsia"
    | "pink"
    | "rose";
};
type ChatRecord60 = {
  [key: string]: unknown;
  kind: "monogram";
  text: string;
  color:
    | "gray"
    | "red"
    | "orange"
    | "amber"
    | "yellow"
    | "lime"
    | "green"
    | "emerald"
    | "teal"
    | "cyan"
    | "sky"
    | "blue"
    | "indigo"
    | "violet"
    | "purple"
    | "fuchsia"
    | "pink"
    | "rose";
};
type ChatRecord61 = {
  [key: string]: unknown;
  type: "project.update";
  commandId: string;
  projectId: string;
  title?: string | null;
  workspaceRoot?: string | null;
  defaultModelSelection?: (ChatRecord31 | null) | null;
  autoPull?: boolean | null;
  projectIcon?:
    | (
        | (ChatRecord59 | { [key: string]: unknown; kind: "emoji"; emoji: string } | ChatRecord60)
        | null
      )
    | null;
  faviconPath?: (string | null) | null;
  defaultThreadEnvMode?: ("local" | "worktree" | null) | null;
  scripts?: Array<ChatRecord30> | null;
};
type ChatRecord62 = {
  [key: string]: unknown;
  type: "project.delete";
  commandId: string;
  projectId: string;
  force?: boolean | null;
};
type ChatRecord63 = {
  [key: string]: unknown;
  canonicalKey: string;
  locator: { [key: string]: unknown; source: "git-remote"; remoteName: string; remoteUrl: string };
  webUrl?: string;
  rootPath?: string;
  displayName?: string;
  provider?: string;
  owner?: string;
  name?: string;
  origin?: { [key: string]: unknown; canonicalKey: string; displayName?: string };
};
type ChatRecord64 = {
  [key: string]: unknown;
  kind: "lucide";
  name: string;
  color:
    | "gray"
    | "red"
    | "orange"
    | "amber"
    | "yellow"
    | "lime"
    | "green"
    | "emerald"
    | "teal"
    | "cyan"
    | "sky"
    | "blue"
    | "indigo"
    | "violet"
    | "purple"
    | "fuchsia"
    | "pink"
    | "rose";
  monogramText?: string | null;
  monogram?: string | null;
};
type ChatRecord65 = {
  [key: string]: unknown;
  id: string;
  title: string;
  workspaceRoot: string;
  repositoryIdentity?: (ChatRecord63 | null) | null;
  faviconPath?: (string | null) | null;
  projectIcon?:
    | (
        | (
            | ChatRecord64
            | { [key: string]: unknown; kind: "emoji"; emoji: string }
            | ChatRecord60
            | { [key: string]: unknown; kind: string }
          )
        | null
      )
    | null;
  defaultModelSelection: ChatRecord31 | null;
  defaultThreadEnvMode?: ("local" | "worktree" | null) | null;
  autoPull?: boolean | null;
  scripts: Array<ChatRecord30>;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};
type ChatRecord66 = {
  [key: string]: unknown;
  active?: boolean | null;
  busy?: boolean | null;
  checked?: "on" | "off" | "mixed" | null;
  editable?: boolean | null;
  enabled?: boolean | null;
  expanded?: boolean | null;
  focused?: boolean | null;
  selected?: boolean | null;
  visible?: boolean | null;
};
type ChatRecord67 = {
  [key: string]: unknown;
  role: string;
  name?: string;
  value?: string;
  description?: string;
  bounds: { [key: string]: unknown; x: number; y: number; width: number; height: number } | null;
  state?: ChatRecord66;
  actions?: Array<string>;
  children: Array<ChatOutput5_Objects_>;
};
type ChatRecord68 = {
  [key: string]: unknown;
  projectId: string;
  repository: string;
  number: number;
  url: string;
};
type ChatRecord69 = {
  [key: string]: unknown;
  isBot?: boolean | null;
  login: string;
  name: string | null;
  avatarUrl: string | null;
};
type ChatRecord70 = {
  [key: string]: unknown;
  state: "open" | "closed" | "merged";
  title: string;
  headBranch: string;
  baseBranch: string;
  isDraft: boolean;
  updatedAt: string | null;
  syncedAt: string;
  closedAt?: (string | null) | null;
  mergedAt?: (string | null) | null;
  author?: (ChatRecord69 | null) | null;
  additions?: number | null;
  deletions?: number | null;
  changedFiles?: number | null;
  reviewDecision?: ("approved" | "changes-requested" | "review-required" | null) | null;
  checksState?: ("passing" | "failing" | "pending" | null) | null;
  mergeability?: "mergeable" | "conflicting" | "unknown" | null;
};
type ChatRecord71 = {
  [key: string]: unknown;
  number: number;
  headBranch: string;
  state: "open" | "closed" | "merged";
};
type ChatRecord72 = {
  [key: string]: unknown;
  kind: "native";
  id: string;
  number: number;
  url: string;
  base: string;
  layers: Array<ChatRecord71>;
};
type ChatRecord73 = {
  [key: string]: unknown;
  startedAt: string;
  headSha: string | null;
  failedChecks: Array<string>;
  passed: boolean;
  passedChecks?: Array<string> | null;
  remarksThrough: string;
  remarkIds: Array<string>;
  conflicting: boolean;
  wakes: number;
};
type ChatRecord74 = {
  [key: string]: unknown;
  host: string;
  repository: string;
  number: number;
  url: string;
  source: "manual" | "created" | "agent" | "stack" | "stack-dismissed";
  linkedAt: string;
  snapshot: ChatRecord70 | null;
  stack: ChatRecord72 | null;
  watch?: ChatRecord73 | null;
};
type ChatRecord75 = {
  [key: string]: unknown;
  parentThreadId: string | null;
  relationshipToParent: "fork" | "subagent" | null;
  rootThreadId: string;
};
type ChatRecord76 = {
  [key: string]: unknown;
  type: "provider_thread";
  providerThreadId: string;
  providerTurnId?: string | null;
};
type ChatRecord77 = {
  [key: string]: unknown;
  requestId?: string | null;
  runId: string;
  resetAt: string;
  autoResume: boolean;
  snooze?: boolean | null;
};
type ChatRecord78 = {
  [key: string]: unknown;
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  id: string;
  projectId: string;
  title: string;
  providerInstanceId: string;
  modelSelection: ChatRecord31;
  runtimeMode: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
  interactionMode: "default" | "plan";
  branch: string | null;
  worktreePath: string | null;
  linkedPullRequest?: (ChatRecord68 | null) | null;
  pullRequests?: Array<ChatRecord74> | null;
  branchPullRequest?: (ChatRecord68 | null) | null;
  activeProviderThreadId: string | null;
  historyOrigin?: "native" | "v1_import" | null;
  lineage: ChatRecord75;
  forkedFrom:
    | (
        | { [key: string]: unknown; type: "run"; threadId: string; runId: string }
        | { [key: string]: unknown; type: "node"; nodeId: string }
        | ChatRecord76
      )
    | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  settledOverride?: ("settled" | "active" | null) | null;
  settledAt?: (string | null) | null;
  unsettledAt?: (string | null) | null;
  snoozedUntil?: (string | null) | null;
  snoozedAt?: (string | null) | null;
  lastSnoozeWakeAt?: (string | null) | null;
  limitRecovery?: (ChatRecord77 | null) | null;
  pinnedAt?: (string | null) | null;
  autoSettleDisabledAt?: (string | null) | null;
  pinOrderKey?: (string | null) | null;
  activeOrderKey?: (string | null) | null;
  lastVisitedAt?: (string | null) | null;
  titleRegeneration?:
    | ({ [key: string]: unknown; requestId: string; startedAt: string } | null)
    | null;
  rollbackRequestId?: string | null;
  rollbackFailure?: ({ [key: string]: unknown; requestId: string; message: string } | null) | null;
  deletedAt: string | null;
};
type ChatRecord79 = {
  [key: string]: unknown;
  kind: "subagent" | "shell" | "monitor" | "task";
  label: string;
  id?: string | null;
};
type ChatRecord80 = {
  [key: string]: unknown;
  disposition: "open" | "stopped" | "disposed";
  nextGeneration: number;
  delivery: {
    [key: string]: unknown;
    generation: number;
    messageId: string;
    taskIds: Array<string>;
  } | null;
};
type ChatRecord81 = {
  [key: string]: unknown;
  type: "existing_worktree";
  worktreePath: string;
  branch?: string | null;
};
type ChatRecord82 = {
  [key: string]: unknown;
  type: "worktree";
  baseRef: string;
  branch?: string | null;
  startFromOrigin?: boolean | null;
};
type ChatRecord83 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  ordinal: number;
  providerInstanceId: string;
  modelSelection: ChatRecord31;
  providerThreadId: string | null;
  userMessageId: string;
  rootNodeId: string | null;
  activeAttemptId: string | null;
  status:
    | "preparing"
    | "queued"
    | "starting"
    | "running"
    | "waiting"
    | "completed"
    | "interrupted"
    | "failed"
    | "cancelled"
    | "rolled_back";
  queuePosition?: (number | null) | null;
  queueHeld?: boolean | null;
  steerWhenReady?: { [key: string]: unknown; runId: string; attemptId: string } | null;
  promotedToRunId?: string | null;
  requestedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  checkpointId: string | null;
  contextHandoffId: string | null;
  restartContinuationOfRunId?: string | null;
  usageLimitContinuationOfRunId?: string | null;
  delegatedTaskId?: string | null;
  workStartedAt?: string | null;
  restartCancelledBackgroundWork?: Array<ChatRecord79> | null;
  sourcePlanRef?: { [key: string]: unknown; threadId: string; planId: string } | null;
  delegatedCompletion?: ChatRecord80 | null;
  workspacePreparation?:
    | (
        | { [key: string]: unknown; type: "root"; branch?: string | null }
        | ChatRecord81
        | ChatRecord82
      )
    | null;
};
type ChatRecord84 = {
  [key: string]: unknown;
  id: string;
  nativeThreadId?: string | null;
  runId: string;
  attemptOrdinal: number;
  rootNodeId: string;
  providerInstanceId: string;
  providerThreadId: string;
  providerTurnId: string | null;
  reason: "initial" | "steering_restart" | "retry" | "provider_recovery";
  status:
    | "pending"
    | "running"
    | "completed"
    | "interrupted"
    | "failed"
    | "cancelled"
    | "superseded";
  startedAt: string | null;
  completedAt: string | null;
};
type ChatRecord85 = {
  [key: string]: unknown;
  driver: string;
  nativeId: string | null;
  strength: "strong" | "weak" | "none";
  fingerprint?: string | null;
  ordinal?: number | null;
};
type ChatRecord86 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId: string | null;
  parentNodeId: string | null;
  rootNodeId: string;
  kind:
    | "root_turn"
    | "assistant_message"
    | "reasoning"
    | "plan"
    | "todo_list"
    | "tool_call"
    | "approval_request"
    | "user_input_request"
    | "subagent"
    | "hook"
    | "system";
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "interrupted"
    | "failed"
    | "cancelled"
    | "rolled_back";
  countsForRun: boolean;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  runtimeRequestId: string | null;
  checkpointScopeId: string | null;
  startedAt: string | null;
  completedAt: string | null;
};
type ChatRecord87 = {
  [key: string]: unknown;
  state: "pending" | "claimed" | "acknowledged" | "delivered" | "disposed";
  observedByRunId: string | null;
};
type ChatRecord88 = {
  [key: string]: unknown;
  runId?: string | null;
  transcriptDir?: string | null;
  scriptPath?: string | null;
};
type ChatRecord89 = {
  [key: string]: unknown;
  index: number;
  label: string;
  agentId?: string | null;
  childThreadId?: string | null;
  state: "queued" | "running" | "completed" | "failed";
  phaseIndex?: number | null;
  phaseTitle?: string | null;
  model?: string | null;
  attempt?: number | null;
  totalTokens?: number | null;
  toolCalls?: number | null;
  durationMs?: number | null;
  queuedAt?: number | null;
  startedAt?: number | null;
  prompt?: string | null;
  result?: string | null;
};
type ChatRecord90 = {
  [key: string]: unknown;
  name?: string | null;
  runHandles?: ChatRecord88 | null;
  phases: Array<{ [key: string]: unknown; index: number; title: string }>;
  agents: Array<ChatRecord89>;
  totalTokens?: number | null;
  toolCalls?: number | null;
  durationMs?: number | null;
};
type ChatRecord91 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId: string | null;
  parentNodeId: string;
  origin: "provider_native" | "app_owned";
  createdBy: "user" | "agent" | "system";
  driver: string;
  providerInstanceId: string;
  providerThreadId: string | null;
  childThreadId: string | null;
  nativeTaskRef: ChatRecord85 | null;
  predecessorTaskId?: string;
  prompt: string;
  title: string | null;
  model: string | null;
  modelSelection?: ChatRecord31 | null;
  completionWake?: "always" | "settled_only" | null;
  completionDelivery?: ChatRecord87 | null;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  progress?: string | null;
  workflow?: ChatRecord90 | null;
  result: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
};
type ChatRecord92 = {
  [key: string]: unknown;
  supportsMultipleProviderThreadsPerSession: boolean;
  supportsModelSwitchInSession: boolean;
  supportsProviderSwitchingViaHandoff: boolean;
  supportsRuntimeModeSwitchInSession: boolean;
  pendingRequestsSurviveRestart: boolean;
};
type ChatRecord93 = {
  [key: string]: unknown;
  canCreateEmptyThread: boolean;
  canReadThreadSnapshot: boolean;
  canRollbackThread: boolean;
  canForkThread: boolean;
  canForkFromTurn: boolean;
  canForkFromSubagentThread: boolean;
  exposesNativeThreadId: boolean;
};
type ChatRecord94 = {
  [key: string]: unknown;
  exposesNativeTurnId: boolean;
  emitsTurnStarted: boolean;
  emitsTurnCompleted: boolean;
  supportsInterrupt: boolean;
  supportsActiveSteering: boolean;
  activeSteeringInterruptsTools?: boolean | null;
  supportsSteeringByInterruptRestart: boolean;
  supportsQueuedMessages: boolean;
  terminalStatusQuality: "strong" | "weak" | "none";
};
type ChatRecord95 = {
  [key: string]: unknown;
  streamsAssistantText: boolean;
  streamsReasoning: boolean;
  streamsToolOutput: boolean;
  streamsPlanText: boolean;
  emitsMessageCompleted: boolean;
};
type ChatRecord96 = {
  [key: string]: unknown;
  exposesToolItemIds: boolean;
  emitsToolStarted: boolean;
  emitsToolCompleted: boolean;
  emitsToolOutput: boolean;
  supportsMcpTools: boolean;
  supportsDynamicToolCallbacks: boolean;
};
type ChatRecord97 = {
  [key: string]: unknown;
  supportsCommandApproval: boolean;
  supportsFileReadApproval: boolean;
  supportsFileChangeApproval: boolean;
  supportsApplyPatchApproval: boolean;
  approvalsHaveNativeRequestIds: boolean;
  approvalCallbacksAreLiveOnly: boolean;
  approvalsCanOriginateFromSubagents: boolean;
};
type ChatRecord98 = {
  [key: string]: unknown;
  emitsPlanUpdated: boolean;
  emitsTodoList: boolean;
  emitsProposedPlan: boolean;
  supportsStructuredQuestions: boolean;
  planDeltasHaveItemIds: boolean;
};
type ChatRecord99 = {
  [key: string]: unknown;
  supportsSubagents: boolean;
  exposesSubagentThreadIds: boolean;
  emitsSubagentLifecycle: boolean;
  canWaitForSubagents: boolean;
  canCloseSubagents: boolean;
  canForkSubagentThread: boolean;
};
type ChatRecord100 = {
  [key: string]: unknown;
  acceptsSystemContext: boolean;
  acceptsDeveloperContext: boolean;
  acceptsSyntheticUserContext: boolean;
  canGenerateSummaries: boolean;
  canConsumeHandoffSummaries: boolean;
  supportsDeltaHandoff: boolean;
  supportsFullThreadHandoff: boolean;
  maxRecommendedHandoffChars: number | null;
};
type ChatRecord101 = {
  [key: string]: unknown;
  appCanCheckpointFilesystem: boolean;
  supportsNestedCheckpointScopes: boolean;
  providerCanRollbackConversation: boolean;
  providerRollbackReturnsSnapshot: boolean;
  providerCanReadConversationSnapshot: boolean;
};
type ChatRecord102 = {
  [key: string]: unknown;
  nativeThreadIds: "strong" | "weak" | "none";
  nativeTurnIds: "strong" | "weak" | "none";
  nativeItemIds: "strong" | "weak" | "none";
  nativeRequestIds: "strong" | "weak" | "none";
};
type ChatRecord103 = {
  [key: string]: unknown;
  sessions: ChatRecord92;
  threads: ChatRecord93;
  turns: ChatRecord94;
  streaming: ChatRecord95;
  tools: ChatRecord96;
  approvals: ChatRecord97;
  planning: ChatRecord98;
  subagents: ChatRecord99;
  context: ChatRecord100;
  checkpointing: ChatRecord101;
  identity: ChatRecord102;
  runtimePolicy?: { [key: string]: unknown; enforcement: "native" | "client-boundary" } | null;
};
type ChatRecord104 = {
  [key: string]: unknown;
  id: string;
  driver: string;
  providerInstanceId: string;
  status: "starting" | "ready" | "running" | "waiting" | "stopped" | "error";
  cwd: string;
  model: string | null;
  capabilities: ChatRecord103;
  createdAt: string;
  updatedAt: string;
  lastError: string | null;
};
type ChatRecord105 = {
  [key: string]: unknown;
  providerThreadId: string;
  providerTurnId?: string | null;
  checkpointId?: string | null;
};
type ChatRecord106 = {
  [key: string]: unknown;
  taskId: string;
  description?: string | null;
  parentTaskId?: string | null;
  kind: "subagent";
  providerInstanceId?: string | null;
  childThreadId?: string | null;
};
type ChatRecord107 = {
  [key: string]: unknown;
  taskId: string;
  description?: string | null;
  parentTaskId?: string | null;
  kind: "command";
};
type ChatRecord108 = {
  [key: string]: unknown;
  taskId: string;
  description?: string | null;
  parentTaskId?: string | null;
  kind: "monitor";
};
type ChatRecord109 = {
  [key: string]: unknown;
  taskId: string;
  description?: string | null;
  parentTaskId?: string | null;
  kind: "background_task";
};
type ChatRecord110 = {
  [key: string]: unknown;
  taskId: string;
  description?: string | null;
  parentTaskId?: string | null;
  kind?: string | null;
};
type ChatRecord111 = {
  [key: string]: unknown;
  usedTokens: number;
  totalProcessedTokens?: number | null;
  maxTokens?: number | null;
  inputTokens?: number | null;
  cachedInputTokens?: number | null;
  outputTokens?: number | null;
  reasoningOutputTokens?: number | null;
  lastUsedTokens?: number | null;
  lastInputTokens?: number | null;
  lastCachedInputTokens?: number | null;
  lastOutputTokens?: number | null;
  lastReasoningOutputTokens?: number | null;
  toolUses?: number | null;
  durationMs?: number | null;
  compactsAutomatically?: boolean | null;
  autoCompactThreshold?: number | null;
  cost?: { [key: string]: unknown; amount: number; currency: string } | null;
};
type ChatRecord112 = {
  [key: string]: unknown;
  modelSelection?: ChatRecord31 | null;
  title?: (string | null) | null;
  updatedAt?: (string | null) | null;
  itemIdentityVersion?: 2 | null;
};
type ChatRecord113 = {
  [key: string]: unknown;
  objective: string;
  status: "active" | "paused" | "blocked" | "usage_limited" | "budget_limited" | "complete";
  tokensUsed?: number | null;
  tokenBudget?: (number | null) | null;
  timeUsedSeconds?: number | null;
  checks?: number | null;
  lastCheck?: string | null;
};
type ChatRecord114 = {
  [key: string]: unknown;
  id: string;
  driver: string;
  providerInstanceId: string;
  providerSessionId: string | null;
  appThreadId: string | null;
  ownerNodeId: string | null;
  nativeThreadRef: ChatRecord85 | null;
  nativeConversationHeadRef: ChatRecord85 | null;
  status: "not_loaded" | "idle" | "active" | "archived" | "closed" | "error";
  firstRunOrdinal: number | null;
  lastRunOrdinal: number | null;
  handoffIds: Array<string>;
  forkedFrom: ChatRecord105 | null;
  pendingBackgroundTasks?:
    | (Array<ChatRecord106 | ChatRecord107 | ChatRecord108 | ChatRecord109 | ChatRecord110> | null)
    | null;
  contextUsage?: ((ChatRecord111 | null) | null) | null;
  nativeMetadata?: ((ChatRecord112 | null) | null) | null;
  goal?: ((ChatRecord113 | null) | null) | null;
  createdAt: string;
  updatedAt: string;
};
type ChatRecord115 = {
  [key: string]: unknown;
  usedTokens: number;
  maxTokens?: (number | null) | null;
  inputTokens?: number | null;
  cachedInputTokens?: number | null;
  outputTokens?: number | null;
  reasoningOutputTokens?: number | null;
  promptCacheTtlMs?: number | null;
  updatedAt: string;
};
type ChatRecord116 = {
  [key: string]: unknown;
  usageScope: "main_agent";
  cachedInputTokens?: number | null;
  cacheCreationTokens?: number | null;
  reasoningTokens?: number | null;
  hasSubagents: boolean;
  usageStatus: "complete";
  inputTokens: number;
  outputTokens: number;
};
type ChatRecord117 = {
  [key: string]: unknown;
  usageScope: "main_agent";
  cachedInputTokens?: number | null;
  cacheCreationTokens?: number | null;
  reasoningTokens?: number | null;
  hasSubagents: boolean;
  usageStatus: "partial" | "unavailable";
  inputTokens?: number | null;
  outputTokens?: number | null;
};
type ChatRecord118 = {
  [key: string]: unknown;
  id: string;
  providerThreadId: string;
  nodeId: string;
  runAttemptId: string | null;
  nativeTurnRef: ChatRecord85 | null;
  ordinal: number;
  status: "pending" | "running" | "completed" | "interrupted" | "failed" | "cancelled";
  startedAt: string | null;
  completedAt: string | null;
  tokenUsage?: ChatRecord115 | null;
  turnTokenUsage?: (ChatRecord116 | ChatRecord117) | null;
};
type ChatRecord119 = {
  [key: string]: unknown;
  id: string;
  nodeId: string;
  providerTurnId: string | null;
  nativeRequestRef: ChatRecord85 | null;
  kind:
    | "command"
    | "file-read"
    | "file-change"
    | "mcp-elicitation"
    | "permission"
    | "dynamic_tool_call"
    | "user_input"
    | "auth_refresh";
  status: "pending" | "resolved" | "expired" | "cancelled";
  responseCapability:
    | { [key: string]: unknown; type: "live"; providerSessionId: string }
    | { [key: string]: unknown; type: "message" }
    | { [key: string]: unknown; type: "not_resumable"; reason: string };
  createdAt: string;
  resolvedAt: string | null;
  decision?: "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel" | null;
  answers?: { [key: string]: unknown } | null;
};
type ChatRecord120 = {
  [key: string]: unknown;
  kind: "delegated_task";
  taskIds: Array<string>;
  childThreadId?: string | null;
};
type ChatRecord121 = {
  [key: string]: unknown;
  kind: "background_task";
  work: "subagent";
  childThreadId?: string | null;
};
type ChatRecord122 = {
  [key: string]: unknown;
  source:
    | ChatRecord120
    | ChatRecord121
    | { [key: string]: unknown; kind: "background_command" }
    | { [key: string]: unknown; kind: "subagent"; childThreadId?: string | null }
    | { [key: string]: unknown; kind: "command" }
    | { [key: string]: unknown; kind: "monitor" }
    | { [key: string]: unknown; kind: "background_task" }
    | { [key: string]: unknown; kind: "system" }
    | { [key: string]: unknown; kind?: string | null };
  outcome: "completed" | "failed" | "cancelled" | "updated" | "unknown";
  summary: string;
  detail?: string | null;
};
type ChatRecord123 = {
  [key: string]: unknown;
  format: "element-tree";
  coordinateSpace: "captured-image";
  imageSize: { [key: string]: unknown; width: number; height: number };
  truncated: boolean;
  root: ChatOutput5_Objects_;
};
type ChatRecord124 = {
  [key: string]: unknown;
  kind: "snap-shot";
  capturedAt: string;
  appName: string;
  windowTitle: string;
  accessibleText?: string | null;
  accessibility?:
    | (
        | { [key: string]: unknown; format: "flat-text"; text: string; truncated: boolean }
        | ChatRecord123
      )
    | null;
  appIdentifier?: string | null;
  appIconDataUrl?: string | null;
};
type ChatRecord125 = {
  [key: string]: unknown;
  type: "image";
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  source?: ChatRecord124 | null;
  claimedUploadId?: string | null;
};
type ChatRecord126 = {
  [key: string]: unknown;
  type: "file";
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  source?: { [key: string]: unknown; _tag: "pasted-text" } | null;
};
type ChatRecord127 = {
  [key: string]: unknown;
  type: string;
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
};
type ChatRecord128 = {
  [key: string]: unknown;
  notification?: ChatRecord122 | null;
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  scheduledTaskId?: string | null;
  senderThreadId?: string | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  role: "user" | "assistant" | "system";
  text: string;
  context?: { [key: string]: unknown; totProjectContext?: string; version: 1; records: Array<unknown> } | null;
  attachments: Array<ChatRecord125 | ChatRecord126 | ChatRecord127>;
  streaming: boolean;
  createdAt: string;
  updatedAt: string;
  delegatedCompletion?: {
    [key: string]: unknown;
    parentRunId: string;
    generation: number;
    taskIds: Array<string>;
  } | null;
};
type ChatRecord129 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string;
  status: "draft" | "active" | "completed" | "superseded";
  detailInTurnItem?: true | null;
  kind: "proposed_plan";
  markdown: string;
};
type ChatRecord130 = {
  [key: string]: unknown;
  id: string;
  text: string;
  status: "pending" | "running" | "completed";
  durationAnchorAt?: string | null;
  durationMs?: number | null;
};
type ChatRecord131 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string;
  status: "draft" | "active" | "completed" | "superseded";
  detailInTurnItem?: true | null;
  kind: "todo_list";
  steps: Array<ChatRecord130>;
  explanation?: string | null;
};
type ChatRecord132 = {
  [key: string]: unknown;
  _tag: "website";
  pageUrl: string;
  faviconUrl?: string | null;
  faviconUrlDark?: string | null;
};
type ChatRecord133 = {
  [key: string]: unknown;
  _tag: "native-app";
  app:
    | { [key: string]: unknown; _tag: "app-id"; appId: string }
    | { [key: string]: unknown; _tag: "display-name"; displayName: string };
};
type ChatRecord134 = {
  [key: string]: unknown;
  key: string;
  name: string;
  kind: "browser" | "computer" | "integration";
  icon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
};
type ChatRecord135 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "notification";
  source:
    | ChatRecord120
    | ChatRecord121
    | { [key: string]: unknown; kind: "background_command" }
    | { [key: string]: unknown; kind: "subagent"; childThreadId?: string | null }
    | { [key: string]: unknown; kind: "command" }
    | { [key: string]: unknown; kind: "monitor" }
    | { [key: string]: unknown; kind: "background_task" }
    | { [key: string]: unknown; kind: "system" }
    | { [key: string]: unknown; kind?: string | null };
  outcome: "completed" | "failed" | "cancelled" | "updated" | "unknown";
  summary: string;
  detail?: string | null;
};
type ChatRecord136 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  type: "user_message";
  messageId: string;
  scheduledTaskId?: string | null;
  senderThreadId?: string | null;
  inputIntent: "turn_start" | "queued_turn" | "steer" | "promoted_queued_to_steer";
  text: string;
  context?: { [key: string]: unknown; totProjectContext?: string; version: 1; records: Array<unknown> } | null;
  attachments: Array<ChatRecord125 | ChatRecord126 | ChatRecord127>;
};
type ChatRecord137 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "assistant_message";
  phase?: "commentary" | "partial_answer" | "final_answer" | null;
  messageId: string;
  text: string;
  attachments?: Array<ChatRecord125 | ChatRecord126 | ChatRecord127> | null;
  streaming: boolean;
};
type ChatRecord138 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "reasoning";
  text: string;
  streaming: boolean;
};
type ChatRecord139 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "proposed_plan";
  planId: string;
  markdown: string;
  streaming: boolean;
};
type ChatRecord140 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "todo_list";
  planId: string;
  steps: Array<ChatRecord130>;
  explanation?: string | null;
};
type ChatRecord141 = {
  [key: string]: unknown;
  id: string;
  header: string;
  question: string;
  options: Array<{
    [key: string]: unknown;
    label: string;
    description: string;
    value?: string | null;
  }>;
  multiSelect?: boolean | null;
  allowCustomAnswer?: boolean | null;
  initialAnswer?: string | null;
  required?: boolean | null;
};
type ChatRecord142 = {
  [key: string]: unknown;
  requestId: string;
  questionTextById?: { [key: string]: string } | null;
  answers: { [key: string]: unknown };
  attachmentsByQuestionId: { [key: string]: Array<ChatRecord125 | ChatRecord126> };
};
type ChatRecord143 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "user_input_request";
  requestId: string;
  questions: Array<ChatRecord141>;
  questionAnswer?: ChatRecord142 | null;
  responseMode?: "message" | null;
};
type ChatRecord144 = {
  [key: string]: unknown;
  operation: string;
  path: string;
  oldPath?: string | null;
  fileType?: string | null;
  mimeType?: string | null;
};
type ChatRecord145 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "file_change";
  fileName: string;
  additions?: number | null;
  deletions?: number | null;
  diffStr?: string | null;
  oldStr?: string | null;
  newStr?: string | null;
  changes?: Array<ChatRecord144> | null;
};
type ChatRecord146 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "command_execution";
  input: string;
  output?: string | null;
  outputOmitted?: boolean | null;
  outputIndicatesFailure?: boolean | null;
  exitCode?: number | null;
};
type ChatRecord147 = {
  [key: string]: unknown;
  fileName: string;
  line?: number | null;
  column?: number | null;
  preview?: string | null;
};
type ChatRecord148 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "file_search";
  pattern?: string | null;
  results?: Array<ChatRecord147> | null;
};
type ChatRecord149 = {
  [key: string]: unknown;
  title?: string | null;
  url?: string | null;
  snippet?: string | null;
};
type ChatRecord150 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "web_search";
  patterns?: Array<string> | null;
  results?: Array<ChatRecord149> | null;
};
type ChatRecord151 = {
  [key: string]: unknown;
  decision: "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel";
  label: string;
  warning?: string | null;
};
type ChatRecord152 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "approval_request";
  requestId: string;
  requestKind: "command" | "file-read" | "file-change" | "mcp-elicitation" | "permission";
  prompt?: string | null;
  appName?: string | null;
  options?: Array<ChatRecord151> | null;
};
type ChatRecord153 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "checkpoint";
  checkpointId: string;
  scopeId: string;
  files: Array<{
    [key: string]: unknown;
    path: string;
    kind: string;
    additions: number;
    deletions: number;
  }>;
};
type ChatRecord154 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "run_interrupt_request";
  message: string;
};
type ChatRecord155 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "run_interrupt_result";
  message: string;
};
type ChatRecord156 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "system_notice";
  message: string;
};
type ChatRecord157 = {
  [key: string]: unknown;
  class:
    | "usage_limit"
    | "provider_error"
    | "transport_error"
    | "permission_error"
    | "validation_error"
    | "unknown";
  message: string;
  code: string | null;
  retryable: boolean | null;
  resetAt?: (string | null) | null;
};
type ChatRecord158 = {
  [key: string]: unknown;
  attempt: number;
  maxAttempts: number | null;
  retryDelayMs: number | null;
};
type ChatRecord159 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "error";
  failure: ChatRecord157;
  retry?: ChatRecord158 | null;
};
type ChatRecord160 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "compaction";
  driver: string | null;
  summary?: string | null;
  beforeTokenCount?: number | null;
  afterTokenCount?: number | null;
};
type ChatRecord161 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "handoff";
  contextHandoffId: string;
  fromProviderThreadIds: Array<string>;
  toProviderThreadId: string;
  fromProviderInstanceIds: Array<string>;
  toProviderInstanceId: string;
  fromModelSelections?: Array<ChatRecord31> | null;
  toModel?: string | null;
  strategy:
    | "delta_since_target_last_seen"
    | "fork_delta_summary"
    | "full_thread_summary"
    | "checkpoint_summary"
    | "manual_context";
  summary?: string | null;
};
type ChatRecord162 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId?: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "fork";
  source:
    | { [key: string]: unknown; type: "run"; threadId: string; runId: string }
    | { [key: string]: unknown; type: "node"; nodeId: string }
    | ChatRecord76;
  targetThreadId: string;
};
type ChatRecord163 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "thread_created";
  targetThreadId: string;
  targetRunId: string | null;
  targetProviderInstanceId: string;
  targetModel: string;
};
type ChatRecord164 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "secret_request";
  label: string;
  reason: string;
  placeholder?: string | null;
  secretStatus: "pending" | "saved" | "declined" | "cancelled";
};
type ChatRecord165 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "subagent";
  subagentId: string;
  origin: "provider_native" | "app_owned";
  driver: string;
  providerInstanceId: string;
  childThreadId: string | null;
  prompt: string;
  progress?: string | null;
  result: string | null;
};
type ChatRecord166 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "dynamic_tool";
  toolName: string | null;
  viewedImagePath?: string | null;
  input: unknown;
  output?: unknown | null;
  outputOmitted?: boolean | null;
};
type ChatRecord167 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string;
  parentScopeId: string | null;
  providerThreadId: string | null;
  kind: "root_run" | "subagent" | "tool" | "provider_thread" | "manual";
  ordinalWithinParent: number;
  advancesAppRunCount: boolean;
  cwd: string;
  createdAt: string;
};
type ChatRecord168 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  scopeId: string;
  runId: string | null;
  nodeId: string;
  parentCheckpointId: string | null;
  ordinalWithinScope: number;
  appRunOrdinal: number | null;
  ref: string;
  status: "ready" | "missing" | "error" | "stale";
  files: Array<{
    [key: string]: unknown;
    path: string;
    kind: string;
    additions: number;
    deletions: number;
  }>;
  capturedAt: string;
};
type ChatRecord169 = {
  [key: string]: unknown;
  role: "user" | "assistant";
  text: string;
  runStatus?: string | null;
  threadId: string;
  runId: string | null;
  itemId: string;
  providerThreadId: string | null;
  status: string;
  kind: string;
};
type ChatRecord170 = {
  [key: string]: unknown;
  messages: Array<ChatRecord169>;
  coverage: string;
  omittedItems: number;
  omittedItemIds?: Array<string> | null;
};
type ChatRecord171 = {
  [key: string]: unknown;
  nativeThreadId: string;
  status: "pending" | "injected" | "inline";
  itemIds: Array<string>;
  omittedItemIds?: Array<string> | null;
};
type ChatRecord172 = {
  [key: string]: unknown;
  id: string;
  transferId?: (string | null) | null;
  threadId: string;
  targetRunId: string;
  fromProviderThreadIds: Array<string>;
  toProviderThreadId: string;
  coveredRunOrdinals: { [key: string]: unknown; from: number; to: number };
  strategy:
    | "delta_since_target_last_seen"
    | "fork_delta_summary"
    | "full_thread_summary"
    | "checkpoint_summary"
    | "manual_context";
  status: "pending" | "ready" | "failed" | "superseded";
  summaryMessageId: string | null;
  summaryText: string;
  history?: ChatRecord170 | null;
  delivery?: ChatRecord171 | null;
  detailInTurnItem?: true | null;
  createdByProviderInstanceId: string | null;
  createdAt: string;
  updatedAt: string;
};
type ChatRecord173 = {
  [key: string]: unknown;
  threadId: string;
  runId?: string | null;
  checkpointId?: string | null;
  turnItemId?: string | null;
  providerThreadRef?: ChatRecord85 | null;
  providerTurnRef?: ChatRecord85 | null;
};
type ChatRecord174 = {
  [key: string]: unknown;
  id: string;
  type: "fork" | "provider_handoff" | "merge_back" | "subagent_spawn" | "subagent_result";
  sourceThreadId: string;
  targetThreadId: string;
  sourcePoint: ChatRecord173;
  basePoint: ChatRecord173 | null;
  sourceProviderInstanceId: string | null;
  targetProviderInstanceId: string | null;
  targetRunId: string | null;
  status:
    | "pending"
    | "resolved_native"
    | "resolved_portable"
    | "failed"
    | "consumed"
    | "superseded";
  resolution:
    | (
        | { [key: string]: unknown; strategy: "native_fork"; providerThreadRef: ChatRecord85 }
        | { [key: string]: unknown; strategy: "portable_context"; contextHandoffId: string }
        | { [key: string]: unknown; strategy: "delta_context"; contextHandoffId: string }
        | { [key: string]: unknown; strategy: "fork_delta_context"; contextHandoffId: string }
        | { [key: string]: unknown; strategy: "checkpoint_context"; contextHandoffId: string }
      )
    | null;
  createdBy: "user" | "agent" | "system";
  error: string | null;
  createdAt: string;
  updatedAt: string;
  consumedAt: string | null;
};
type ChatRecord175 = {
  [key: string]: unknown;
  position: number;
  visibility: "local" | "inherited" | "synthetic";
  sourceThreadId: string;
  sourceItemId: string;
  item:
    | ChatRecord135
    | ChatRecord136
    | ChatRecord137
    | ChatRecord138
    | ChatRecord139
    | ChatRecord140
    | ChatRecord143
    | ChatRecord145
    | ChatRecord146
    | ChatRecord148
    | ChatRecord150
    | ChatRecord152
    | ChatRecord153
    | ChatRecord154
    | ChatRecord155
    | ChatRecord156
    | ChatRecord159
    | ChatRecord160
    | ChatRecord161
    | ChatRecord162
    | ChatRecord163
    | ChatRecord164
    | ChatRecord165
    | ChatRecord166
    | { [key: string]: unknown; type: string };
};
type ChatRecord176 = {
  [key: string]: unknown;
  thread: ChatRecord78;
  runs: Array<ChatRecord83>;
  attempts: Array<ChatRecord84>;
  nodes: Array<ChatRecord86>;
  subagents: Array<ChatRecord91>;
  providerSessions: Array<ChatRecord104>;
  providerThreads: Array<ChatRecord114>;
  providerTurns: Array<ChatRecord118>;
  runtimeRequests: Array<ChatRecord119>;
  messages: Array<ChatRecord128>;
  plans: Array<ChatRecord129 | ChatRecord131>;
  turnItems: Array<
    | ChatRecord135
    | ChatRecord136
    | ChatRecord137
    | ChatRecord138
    | ChatRecord139
    | ChatRecord140
    | ChatRecord143
    | ChatRecord145
    | ChatRecord146
    | ChatRecord148
    | ChatRecord150
    | ChatRecord152
    | ChatRecord153
    | ChatRecord154
    | ChatRecord155
    | ChatRecord156
    | ChatRecord159
    | ChatRecord160
    | ChatRecord161
    | ChatRecord162
    | ChatRecord163
    | ChatRecord164
    | ChatRecord165
    | ChatRecord166
    | { [key: string]: unknown; type: string }
  >;
  checkpointScopes: Array<ChatRecord167>;
  checkpoints: Array<ChatRecord168>;
  contextHandoffs: Array<ChatRecord172>;
  contextTransfers: Array<ChatRecord174>;
  visibleTurnItems: Array<ChatRecord175>;
  updatedAt: string;
};
type ChatRecord177 = {
  [key: string]: unknown;
  role: string;
  name?: string;
  value?: string;
  description?: string;
  bounds: { [key: string]: unknown; x: number; y: number; width: number; height: number } | null;
  state?: ChatRecord66;
  actions?: Array<string>;
  children: Array<ChatInput6_Objects_>;
};
type ChatRecord178 = {
  [key: string]: unknown;
  ref: { [key: string]: unknown; driver: string; nativeId: string; strength: "strong" };
  metadata?: ChatRecord112 | null;
};
type ChatRecord179 = {
  [key: string]: unknown;
  type: "thread.create";
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  commandId: string;
  threadId: string;
  projectId: string;
  title: string;
  modelSelection: ChatRecord31;
  runtimeMode: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
  interactionMode: "default" | "plan";
  branch: string | null;
  worktreePath: string | null;
  importedNativeThread?: ChatRecord178 | null;
};
type ChatRecord180 = {
  [key: string]: unknown;
  type: "thread.delete";
  commandId: string;
  threadId: string;
  expectedIdleRunIds?: Array<string> | null;
};
type ChatRecord181 = {
  [key: string]: unknown;
  type: "thread.settle";
  commandId: string;
  threadId: string;
  settledAt?: string | null;
};
type ChatRecord182 = {
  [key: string]: unknown;
  type: "thread.auto-settle";
  commandId: string;
  threadId: string;
  snapshotAt: string;
  settledAt?: string | null;
};
type ChatRecord183 = {
  [key: string]: unknown;
  type: "thread.unsettle";
  commandId: string;
  threadId: string;
  reason: "user";
};
type ChatRecord184 = {
  [key: string]: unknown;
  type: "thread.snooze";
  commandId: string;
  threadId: string;
  snoozedUntil: string;
};
type ChatRecord185 = {
  [key: string]: unknown;
  type: "thread.unsnooze";
  commandId: string;
  threadId: string;
  reason: "user";
};
type ChatRecord186 = {
  [key: string]: unknown;
  type: "thread.auto-settle.set";
  commandId: string;
  threadId: string;
  enabled: boolean;
};
type ChatRecord187 = {
  [key: string]: unknown;
  type: "thread.pin";
  commandId: string;
  threadId: string;
  orderKey?: string | null;
};
type ChatRecord188 = {
  [key: string]: unknown;
  type: "thread.pin.reorder";
  commandId: string;
  threadId: string;
  orderKey: string;
};
type ChatRecord189 = {
  [key: string]: unknown;
  type: "thread.active.reorder";
  commandId: string;
  threadId: string;
  orderKey: string;
};
type ChatRecord190 = {
  [key: string]: unknown;
  type: "thread.visit";
  commandId: string;
  threadId: string;
  visitedAt: string;
};
type ChatRecord191 = {
  [key: string]: unknown;
  runId: string;
  resetAt: string;
  autoResume?: boolean | null;
  snooze?: boolean | null;
};
type ChatRecord192 = {
  [key: string]: unknown;
  type: "thread.metadata.update";
  commandId: string;
  threadId: string;
  title?: string | null;
  regenerateTitle?: boolean | null;
  branch?: (string | null) | null;
  worktreePath?: (string | null) | null;
  expectedWorktreePath?: (string | null) | null;
  expectedBranch?: (string | null) | null;
  expectedEmpty?: boolean | null;
  expectedIdle?: boolean | null;
  recoverMissingWorktreeRunId?: string;
  limitRecovery?: (ChatRecord191 | null) | null;
  linkedPullRequest?: (ChatRecord68 | null) | null;
};
type ChatRecord193 = {
  [key: string]: unknown;
  type: "thread.pull-request.link";
  commandId: string;
  threadId: string;
  host: string;
  repository: string;
  number: number;
  url: string;
  source: "manual" | "created" | "agent" | "stack" | "stack-dismissed";
};
type ChatRecord194 = {
  [key: string]: unknown;
  type: "thread.pull-request.unlink";
  commandId: string;
  threadId: string;
  host: string;
  repository: string;
  number: number;
};
type ChatRecord195 = {
  [key: string]: unknown;
  type: "thread.pull-request-link.sync";
  commandId: string;
  threadId: string;
  host: string;
  repository: string;
  number: number;
  snapshot: ChatRecord70;
  stack: ChatRecord72 | null;
};
type ChatRecord196 = {
  [key: string]: unknown;
  url: string;
  source: "manual" | "created" | "agent" | "stack" | "stack-dismissed";
};
type ChatRecord197 = {
  [key: string]: unknown;
  type: "thread.pull-request.watch";
  commandId: string;
  threadId: string;
  host: string;
  repository: string;
  number: number;
  watching: boolean;
  link?: ChatRecord196 | null;
};
type ChatRecord198 = {
  [key: string]: unknown;
  workspaceRoot: string;
  branch: string | null;
  worktreePath: string | null;
  linkedPullRequest: ChatRecord68 | null;
  branchPullRequest: ChatRecord68 | null;
};
type ChatRecord199 = {
  [key: string]: unknown;
  type: "thread.pull-request.sync";
  commandId: string;
  threadId: string;
  projectId: string;
  snapshotSequence: number;
  expected: ChatRecord198;
  branchPullRequest: ChatRecord68 | null;
  linkedPullRequest?: ChatRecord68 | null;
};
type ChatRecord200 = {
  [key: string]: unknown;
  type: "thread.title.regeneration.complete";
  commandId: string;
  threadId: string;
  requestId: string;
  title?: string | null;
};
type ChatRecord201 = {
  [key: string]: unknown;
  type: "thread.runtime-mode.set";
  commandId: string;
  threadId: string;
  runtimeMode: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
};
type ChatRecord202 = {
  [key: string]: unknown;
  type: "thread.interaction-mode.set";
  commandId: string;
  threadId: string;
  interactionMode: "default" | "plan";
};
type ChatRecord203 = {
  [key: string]: unknown;
  type: "thread.model-selection.set";
  commandId: string;
  threadId: string;
  modelSelection: ChatRecord31;
};
type ChatRecord204 = {
  [key: string]: unknown;
  type: "provider-session.detach";
  commandId: string;
  threadId: string;
  providerSessionId: string;
  reason?: string | null;
};
type ChatRecord205 = {
  [key: string]: unknown;
  format: "element-tree";
  coordinateSpace: "captured-image";
  imageSize: { [key: string]: unknown; width: number; height: number };
  truncated: boolean;
  root: ChatInput6_Objects_;
};
type ChatRecord206 = {
  [key: string]: unknown;
  kind: "snap-shot";
  capturedAt: string;
  appName: string;
  windowTitle: string;
  accessibleText?: string | null;
  accessibility?:
    | (
        | { [key: string]: unknown; format: "flat-text"; text: string; truncated: boolean }
        | ChatRecord205
      )
    | null;
  appIdentifier?: string | null;
  appIconDataUrl?: string | null;
};
type ChatRecord207 = {
  [key: string]: unknown;
  type: "image";
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  source?: ChatRecord206 | null;
  claimedUploadId?: string | null;
};
type ChatRecord208 = {
  [key: string]: unknown;
  type: "defer_start";
  workspaceStrategy?:
    | (
        | { [key: string]: unknown; type: "root"; branch?: string | null }
        | ChatRecord81
        | ChatRecord82
      )
    | null;
};
type ChatRecord209 = {
  [key: string]: unknown;
  type: "message.dispatch";
  notification?: ChatRecord122 | null;
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  scheduledTaskId?: string | null;
  senderThreadId?: string | null;
  commandId: string;
  threadId: string;
  messageId: string;
  text: string;
  context?: { [key: string]: unknown; totProjectContext?: string; version: 1; records: Array<unknown> } | null;
  attachments: Array<ChatRecord207 | ChatRecord126 | ChatRecord127>;
  titleSeed?: string | null;
  modelSelection?: ChatRecord31 | null;
  preserveActiveModel?: boolean | null;
  sourcePlanRef?: { [key: string]: unknown; threadId: string; planId: string } | null;
  restartContinuationOfRunId?: string | null;
  usageLimitContinuationOfRunId?: string | null;
  manualContinuationOfRunId?: string | null;
  expectedIdleRun?: { runId: string; branch: string | null; worktreePath: string | null };
  resumeQueuedRunIds?: Array<string> | null;
  usageLimitRecoveryRequestId?: string | null;
  deliveryIntent?: "auto" | "steer" | "restart" | null;
  delegatedCompletion?: {
    [key: string]: unknown;
    parentRunId: string;
    generation: number;
    taskIds: Array<string>;
  } | null;
  dispatchMode:
    | ChatRecord208
    | { [key: string]: unknown; type: "steer_active"; targetRunId: string }
    | { [key: string]: unknown; type: "restart_active"; targetRunId: string }
    | { [key: string]: unknown; type: "queue_after_active" }
    | { [key: string]: unknown; type: "start_immediately" };
};
type ChatRecord210 = {
  [key: string]: unknown;
  type: "prepared-run.release";
  commandId: string;
  threadId: string;
  runId: string;
};
type ChatRecord211 = {
  [key: string]: unknown;
  type: "notification.delivery.accept";
  commandId: string;
  threadId: string;
  messageId: string;
};
type ChatRecord212 = {
  [key: string]: unknown;
  type: "tot.fact.record";
  commandId: string;
  threadId: string;
  messageId: string;
  text: string;
  context?: { [key: string]: unknown; totProjectContext?: string; version: 1; records: Array<unknown> } | null;
  role?: "assistant" | "user" | null;
  attachments?: Array<ChatRecord207 | ChatRecord126 | ChatRecord127> | null;
  visual?: unknown;
  proof: string;
};
type ChatRecord213 = {
  [key: string]: unknown;
  type: "prepared-run.progress";
  commandId: string;
  threadId: string;
  runId: string;
  phase: "worktree" | "setup";
};
type ChatRecord214 = {
  [key: string]: unknown;
  type: "prepared-run.fail";
  commandId: string;
  threadId: string;
  runId: string;
  failure: ChatRecord157;
};
type ChatRecord215 = {
  [key: string]: unknown;
  type: "prepared-run.retry";
  commandId: string;
  threadId: string;
  runId: string;
};
type ChatRecord216 = {
  [key: string]: unknown;
  type: "subagent.stop";
  commandId: string;
  threadId: string;
  runId: string;
  subagentId: string;
};
type ChatRecord217 = {
  [key: string]: unknown;
  type: "run.interrupt";
  commandId: string;
  threadId: string;
  runId: string;
  reason?: string | null;
  holdQueue?: boolean | null;
};
type ChatRecord218 = {
  [key: string]: unknown;
  type: "queued-message.promote-to-steer";
  commandId: string;
  threadId: string;
  queuedRunId: string;
  targetRunId: string;
  expectedMessageId?: string;
};
type ChatRecord219 = {
  [key: string]: unknown;
  type: "queued-run.reorder";
  commandId: string;
  threadId: string;
  runId: string;
  beforeRunId: string | null;
};
type ChatRecord220 = {
  [key: string]: unknown;
  type: "queued-run.cancel";
  commandId: string;
  threadId: string;
  runId: string;
  expectedMessageId?: string;
};
type ChatRecord221 = {
  [key: string]: unknown;
  type: "queued-run.edit";
  context?: { [key: string]: unknown; totProjectContext?: string; version: 1; records: Array<unknown> } | null;
  commandId: string;
  threadId: string;
  runId: string;
  text: string;
  attachments?: Array<ChatRecord207 | ChatRecord126 | ChatRecord127> | null;
};
type ChatRecord222 = {
  [key: string]: unknown;
  type: "runtime-request.respond";
  commandId: string;
  threadId: string;
  requestId: string;
  decision?: "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel" | null;
  answers?: { [key: string]: unknown } | null;
  attachmentsByQuestionId?: { [key: string]: Array<ChatRecord207 | ChatRecord126> } | null;
};
type ChatRecord223 = {
  [key: string]: unknown;
  type: "thread.user-input.dismiss";
  commandId: string;
  threadId: string;
  requestId: string;
};
type ChatRecord224 = {
  [key: string]: unknown;
  type: "checkpoint.rollback";
  restoreFiles?: boolean | null;
  commandId: string;
  threadId: string;
  scopeId: string;
  checkpointId: string;
};
type ChatRecord225 = {
  [key: string]: unknown;
  type: "thread.fork";
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  commandId: string;
  sourceThreadId: string;
  targetThreadId: string;
  sourcePoint:
    | { [key: string]: unknown; type: "latest_stable" }
    | { [key: string]: unknown; type: "run"; runId: string }
    | { [key: string]: unknown; type: "checkpoint"; checkpointId: string };
  title?: string | null;
  createdAt?: string | null;
};
type ChatRecord226 = {
  [key: string]: unknown;
  type: "thread.merge_back";
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  commandId: string;
  sourceThreadId: string;
  targetThreadId: string;
  sourcePoint:
    | { [key: string]: unknown; type: "latest_stable" }
    | { [key: string]: unknown; type: "run"; runId: string }
    | { [key: string]: unknown; type: "checkpoint"; checkpointId: string };
  createdAt?: string | null;
};
type ChatRecord227 = {
  [key: string]: unknown;
  type: "delegated_task.request";
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  commandId: string;
  parentThreadId: string;
  parentRunId: string;
  parentNodeId: string;
  task: string;
  title?: string | null;
  modelSelection: ChatRecord31;
  runtimeMode: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
  interactionMode: "default" | "plan";
  workspaceStrategy?:
    | (
        | { [key: string]: unknown; type: "root"; branch?: string | null }
        | ChatRecord81
        | ChatRecord82
      )
    | null;
  completionWake?: "always" | "settled_only" | null;
  createdAt?: string | null;
};
type ChatRecord228 = {
  [key: string]: unknown;
  type: "delegated_task.wake-policy";
  commandId: string;
  parentThreadId: string;
  taskId: string;
  completionWake: "always" | "settled_only";
};
type ChatRecord229 = {
  [key: string]: unknown;
  type: "delegated_task.completion-delivery.acknowledge";
  commandId: string;
  parentThreadId: string;
  taskId: string;
  observedByRunId: string | null;
};
type ChatRecord230 = {
  [key: string]: unknown;
  type: "delegated_task.completion-delivery.dispose";
  commandId: string;
  parentThreadId: string;
  taskId: string;
};
type ChatRecord231 = {
  [key: string]: unknown;
  type: "thread.created.record";
  commandId: string;
  parentThreadId: string;
  parentRunId: string;
  parentNodeId: string;
  targetThreadId: string;
  targetRunId: string | null;
};
type ChatRecord232 = {
  [key: string]: unknown;
  type: "provider.switch";
  commandId: string;
  threadId: string;
  modelSelection: ChatRecord31;
};
type ChatRecord233 = {
  [key: string]: unknown;
  threadId: string;
  afterSequence?: number;
  requestCompletionMarker?: boolean;
  acceptBoundedSnapshot?: boolean;
  acceptCompactTurnItems?: boolean;
  acceptMinimalSnapshot?: boolean;
  changesOnly?: boolean;
  viewer?: "visible" | "presence";
};
type ChatRecord234 = {
  [key: string]: unknown;
  role: string;
  name?: string;
  value?: string;
  description?: string;
  bounds: { [key: string]: unknown; x: number; y: number; width: number; height: number } | null;
  state?: ChatRecord66;
  actions?: Array<string>;
  children: Array<ChatEvent7_Objects_>;
};
type ChatRecord235 = {
  [key: string]: unknown;
  format: "element-tree";
  coordinateSpace: "captured-image";
  imageSize: { [key: string]: unknown; width: number; height: number };
  truncated: boolean;
  root: ChatEvent7_Objects_;
};
type ChatRecord236 = {
  [key: string]: unknown;
  kind: "snap-shot";
  capturedAt: string;
  appName: string;
  windowTitle: string;
  accessibleText?: string | null;
  accessibility?:
    | (
        | { [key: string]: unknown; format: "flat-text"; text: string; truncated: boolean }
        | ChatRecord235
      )
    | null;
  appIdentifier?: string | null;
  appIconDataUrl?: string | null;
};
type ChatRecord237 = {
  [key: string]: unknown;
  type: "image";
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  source?: ChatRecord236 | null;
  claimedUploadId?: string | null;
};
type ChatRecord238 = {
  [key: string]: unknown;
  notification?: ChatRecord122 | null;
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  scheduledTaskId?: string | null;
  senderThreadId?: string | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  role: "user" | "assistant" | "system";
  text: string;
  context?: { [key: string]: unknown; totProjectContext?: string; version: 1; records: Array<unknown> } | null;
  attachments: Array<ChatRecord237 | ChatRecord126 | ChatRecord127>;
  streaming: boolean;
  createdAt: string;
  updatedAt: string;
  delegatedCompletion?: {
    [key: string]: unknown;
    parentRunId: string;
    generation: number;
    taskIds: Array<string>;
  } | null;
};
type ChatRecord239 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  type: "user_message";
  messageId: string;
  scheduledTaskId?: string | null;
  senderThreadId?: string | null;
  inputIntent: "turn_start" | "queued_turn" | "steer" | "promoted_queued_to_steer";
  text: string;
  context?: { [key: string]: unknown; totProjectContext?: string; version: 1; records: Array<unknown> } | null;
  attachments: Array<ChatRecord237 | ChatRecord126 | ChatRecord127>;
};
type ChatRecord240 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "assistant_message";
  phase?: "commentary" | "partial_answer" | "final_answer" | null;
  messageId: string;
  text: string;
  attachments?: Array<ChatRecord237 | ChatRecord126 | ChatRecord127> | null;
  streaming: boolean;
};
type ChatRecord241 = {
  [key: string]: unknown;
  requestId: string;
  questionTextById?: { [key: string]: string } | null;
  answers: { [key: string]: unknown };
  attachmentsByQuestionId: { [key: string]: Array<ChatRecord237 | ChatRecord126> };
};
type ChatRecord242 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "user_input_request";
  requestId: string;
  questions: Array<ChatRecord141>;
  questionAnswer?: ChatRecord241 | null;
  responseMode?: "message" | null;
};
type ChatRecord243 = {
  [key: string]: unknown;
  position: number;
  visibility: "local" | "inherited" | "synthetic";
  sourceThreadId: string;
  sourceItemId: string;
  item:
    | ChatRecord135
    | ChatRecord239
    | ChatRecord240
    | ChatRecord138
    | ChatRecord139
    | ChatRecord140
    | ChatRecord242
    | ChatRecord145
    | ChatRecord146
    | ChatRecord148
    | ChatRecord150
    | ChatRecord152
    | ChatRecord153
    | ChatRecord154
    | ChatRecord155
    | ChatRecord156
    | ChatRecord159
    | ChatRecord160
    | ChatRecord161
    | ChatRecord162
    | ChatRecord163
    | ChatRecord164
    | ChatRecord165
    | ChatRecord166
    | { [key: string]: unknown; type: string };
};
type ChatRecord244 = {
  [key: string]: unknown;
  thread: ChatRecord78;
  runs: Array<ChatRecord83>;
  attempts: Array<ChatRecord84>;
  nodes: Array<ChatRecord86>;
  subagents: Array<ChatRecord91>;
  providerSessions: Array<ChatRecord104>;
  providerThreads: Array<ChatRecord114>;
  providerTurns: Array<ChatRecord118>;
  runtimeRequests: Array<ChatRecord119>;
  messages: Array<ChatRecord238>;
  plans: Array<ChatRecord129 | ChatRecord131>;
  turnItems: Array<
    | ChatRecord135
    | ChatRecord239
    | ChatRecord240
    | ChatRecord138
    | ChatRecord139
    | ChatRecord140
    | ChatRecord242
    | ChatRecord145
    | ChatRecord146
    | ChatRecord148
    | ChatRecord150
    | ChatRecord152
    | ChatRecord153
    | ChatRecord154
    | ChatRecord155
    | ChatRecord156
    | ChatRecord159
    | ChatRecord160
    | ChatRecord161
    | ChatRecord162
    | ChatRecord163
    | ChatRecord164
    | ChatRecord165
    | ChatRecord166
    | { [key: string]: unknown; type: string }
  >;
  checkpointScopes: Array<ChatRecord167>;
  checkpoints: Array<ChatRecord168>;
  contextHandoffs: Array<ChatRecord172>;
  contextTransfers: Array<ChatRecord174>;
  visibleTurnItems: Array<ChatRecord243>;
  updatedAt: string;
};
type ChatRecord245 = {
  [key: string]: unknown;
  kind: "snapshot";
  snapshotSequence: number;
  projection: ChatRecord244;
  historyCursor?: string | null;
  hasMoreHistory?: boolean;
  latestLocalTurnOrdinal?: number | null;
  payloadBudgetExceeded?: boolean;
  turnItemsOmitLocalVisible?: true;
};
type ChatRecord246 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "thread.created";
  payload: ChatRecord78;
};
type ChatRecord247 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type:
    | "thread.archived"
    | "thread.unarchived"
    | "thread.deleted"
    | "thread.settled"
    | "thread.unsettled"
    | "thread.snoozed"
    | "thread.unsnoozed"
    | "thread.pinned"
    | "thread.auto-settle-set"
    | "thread.unpinned"
    | "thread.pin-reordered"
    | "thread.active-reordered"
    | "thread.visited"
    | "thread.marked-unread"
    | "thread.metadata-updated"
    | "thread.pull-request-synced"
    | "thread.runtime-mode-updated"
    | "thread.interaction-mode-updated"
    | "thread.model-selection-updated"
    | "thread.provider-switched";
  payload: ChatRecord78;
};
type ChatRecord248 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "thread.pull-request-link-updated";
  payload: ChatRecord74;
};
type ChatRecord249 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "run.created";
  payload: ChatRecord83;
};
type ChatRecord250 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "run.updated";
  payload: ChatRecord83;
};
type ChatRecord251 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "run.background-work-cancelled";
  payload: {
    [key: string]: unknown;
    runId: string;
    restartCancelledBackgroundWork: Array<ChatRecord79>;
  };
};
type ChatRecord252 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "run-attempt.created";
  payload: ChatRecord84;
};
type ChatRecord253 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "run-attempt.updated";
  payload: ChatRecord84;
};
type ChatRecord254 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "node.updated";
  payload: ChatRecord86;
};
type ChatRecord255 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "subagent.updated";
  payload: ChatRecord91;
};
type ChatRecord256 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "provider-session.attached" | "provider-session.updated";
  payload: ChatRecord104;
};
type ChatRecord257 = {
  [key: string]: unknown;
  providerSessionId: string;
  detachedAt: string;
  reason?: string | null;
};
type ChatRecord258 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "provider-session.detached";
  payload: ChatRecord257;
};
type ChatRecord259 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "provider-thread.updated";
  payload: ChatRecord114;
};
type ChatRecord260 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "provider-turn.updated";
  payload: ChatRecord118;
};
type ChatRecord261 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "runtime-request.updated";
  payload: ChatRecord119;
};
type ChatRecord262 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "message.updated";
  payload: ChatRecord238;
};
type ChatRecord263 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "turn-item.updated";
  payload:
    | ChatRecord135
    | ChatRecord239
    | ChatRecord240
    | ChatRecord138
    | ChatRecord139
    | ChatRecord140
    | ChatRecord242
    | ChatRecord145
    | ChatRecord146
    | ChatRecord148
    | ChatRecord150
    | ChatRecord152
    | ChatRecord153
    | ChatRecord154
    | ChatRecord155
    | ChatRecord156
    | ChatRecord159
    | ChatRecord160
    | ChatRecord161
    | ChatRecord162
    | ChatRecord163
    | ChatRecord164
    | ChatRecord165
    | ChatRecord166;
};
type ChatRecord264 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "plan.updated";
  payload: ChatRecord129 | ChatRecord131;
};
type ChatRecord265 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "checkpoint-scope.created";
  payload: ChatRecord167;
};
type ChatRecord266 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "checkpoint.captured";
  payload: ChatRecord168;
};
type ChatRecord267 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "checkpoint.rollback-requested";
  payload: { [key: string]: unknown; scopeId: string; checkpointId: string; requestedAt: string };
};
type ChatRecord268 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "context-handoff.updated";
  payload: ChatRecord172;
};
type ChatRecord269 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "context-transfer.created";
  payload: ChatRecord174;
};
type ChatRecord270 = {
  [key: string]: unknown;
  id: string;
  threadId: string;
  runId?: string | null;
  nodeId?: string | null;
  driver?: string | null;
  providerInstanceId?: string | null;
  rawEventId?: string | null;
  occurredAt: string;
  type: "context-transfer.updated";
  payload: ChatRecord174;
};
type ChatRecord271 = {
  [key: string]: unknown;
  kind: "event";
  sequence: number;
  event:
    | ChatRecord246
    | ChatRecord247
    | ChatRecord248
    | ChatRecord249
    | ChatRecord250
    | ChatRecord251
    | ChatRecord252
    | ChatRecord253
    | ChatRecord254
    | ChatRecord255
    | ChatRecord256
    | ChatRecord258
    | ChatRecord259
    | ChatRecord260
    | ChatRecord261
    | ChatRecord262
    | ChatRecord263
    | ChatRecord264
    | ChatRecord265
    | ChatRecord266
    | ChatRecord267
    | ChatRecord268
    | ChatRecord269
    | ChatRecord270;
};
type ChatRecord272 = {
  [key: string]: unknown;
  kind: "event";
  sequence: number;
  event: { [key: string]: unknown; type: string; payload?: unknown | null };
};
type ChatRecord273 = {
  [key: string]: unknown;
  id: string;
  kind:
    | "command"
    | "file-read"
    | "file-change"
    | "mcp-elicitation"
    | "permission"
    | "dynamic_tool_call"
    | "user_input"
    | "auth_refresh";
  createdAt: string;
};
type ChatRecord274 = {
  [key: string]: unknown;
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  updatedAt: string;
};
type ChatRecord275 = {
  [key: string]: unknown;
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  id: string;
  projectId: string;
  title: string;
  providerInstanceId: string;
  modelSelection: ChatRecord31;
  runtimeMode: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
  interactionMode: "default" | "plan";
  branch: string | null;
  worktreePath: string | null;
  linkedPullRequest?: (ChatRecord68 | null) | null;
  pullRequests?: Array<ChatRecord74> | null;
  branchPullRequest?: (ChatRecord68 | null) | null;
  lineage: ChatRecord75;
  forkedFrom:
    | (
        | (
            | { [key: string]: unknown; type: "run"; threadId: string; runId: string }
            | { [key: string]: unknown; type: "node"; nodeId: string }
            | ChatRecord76
          )
        | null
      )
    | null;
  activeProviderThreadId: string | null;
  historyOrigin?: "native" | "v1_import" | null;
  latestRunId: string | null;
  displayedRunModel?: string | null;
  displayedRunProviderInstanceId?: string | null;
  latestRunRequestedAt?: (string | null) | null;
  latestRunStartedAt?: (string | null) | null;
  latestRunCompletedAt?: (string | null) | null;
  activeRunId: string | null;
  heldQueueCount?: number;
  activityRunStartedAt?: (string | null) | null;
  activityRunStatus?: ("preparing" | "starting" | "running" | "waiting" | null) | null;
  status:
    | "idle"
    | "preparing"
    | "queued"
    | "starting"
    | "running"
    | "waiting"
    | "completed"
    | "interrupted"
    | "failed"
    | "cancelled"
    | "rolled_back";
  lastError?: (string | null) | null;
  lastErrorClass?:
    | (
        | "usage_limit"
        | "provider_error"
        | "transport_error"
        | "permission_error"
        | "validation_error"
        | "unknown"
        | null
      )
    | null;
  usageLimitResetAt?: (string | null) | null;
  pendingRuntimeRequest: ChatRecord273 | null;
  latestVisibleMessage: ChatRecord274 | null;
  latestUserMessageAt: string | null;
  latestUserAuthoredMessageAt?: (string | null) | null;
  hasActionableProposedPlan: boolean;
  pendingBackgroundTasks?:
    | (Array<ChatRecord106 | ChatRecord107 | ChatRecord108 | ChatRecord109 | ChatRecord110> | null)
    | null;
  providerInstanceHistory?: (Array<string> | null) | null;
  goal?: (ChatRecord113 | null) | null;
  itemCount: number;
  visibleItemCount: number;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  settledOverride: "settled" | "active" | null;
  settledAt: string | null;
  unsettledAt?: (string | null) | null;
  snoozedUntil?: (string | null) | null;
  snoozedAt?: (string | null) | null;
  limitRecovery?: (ChatRecord77 | null) | null;
  pinnedAt?: (string | null) | null;
  autoSettleDisabledAt?: (string | null) | null;
  pinOrderKey?: (string | null) | null;
  activeOrderKey?: (string | null) | null;
  lastVisitedAt?: (string | null) | null;
  titleRegeneration?:
    | ({ [key: string]: unknown; requestId: string; startedAt: string } | null)
    | null;
  deletedAt: string | null;
};
type ChatRecord276 = {
  [key: string]: unknown;
  id: string;
  title: string;
  workspaceRoot: string;
  repositoryIdentity?: (ChatRecord63 | null) | null;
  defaultModelSelection: ChatRecord31 | null;
  defaultThreadEnvMode?: ("local" | "worktree" | null) | null;
  autoPull?: boolean | null;
  faviconPath?: (string | null) | null;
  projectIcon?:
    | (
        | (
            | ChatRecord64
            | { [key: string]: unknown; kind: "emoji"; emoji: string }
            | ChatRecord60
            | { [key: string]: unknown; kind: string }
          )
        | null
      )
    | null;
  scripts: Array<ChatRecord30>;
  createdAt: string;
  updatedAt: string;
};
type ChatRecord277 = {
  [key: string]: unknown;
  schemaVersion: number;
  snapshotSequence: number;
  threads: Array<ChatRecord275>;
  archivedThreads: Array<ChatRecord275>;
  projects: Array<ChatRecord276>;
};
type ChatRecord278 = {
  [key: string]: unknown;
  kind: "snapshot";
  snapshot: ChatRecord277;
  resolvedRepositoryIdentityRoots?: Array<string>;
};
type ChatRecord279 = {
  [key: string]: unknown;
  kind: "thread.updated";
  sequence: number;
  location: "active" | "archive";
  thread: ChatRecord275;
};
type ChatRecord280 = {
  [key: string]: unknown;
  kind: "thread.removed";
  sequence: number;
  location: "active" | "archive";
  threadId: string;
};
type ChatRecord281 = {
  [key: string]: unknown;
  environmentThemes?: boolean | null;
  usageLimitSources?: boolean | null;
  usageLimitsCommand?: boolean | null;
};
type ChatRecord282 = {
  [key: string]: unknown;
  command:
    | "sidebar.toggle"
    | "navigation.back"
    | "navigation.forward"
    | "terminal.toggle"
    | "terminal.split"
    | "terminal.splitVertical"
    | "terminal.new"
    | "terminal.close"
    | "rightPanel.toggle"
    | "rightPanel.new"
    | "threadPanel.toggle"
    | "rightPanel.toggleMaximized"
    | "rightPanel.close"
    | "view.reopenClosed"
    | "pullRequest.copyNumber"
    | "diff.toggle"
    | "preview.toggle"
    | "preview.refresh"
    | "preview.focusUrl"
    | "preview.zoomIn"
    | "preview.zoomOut"
    | "preview.resetZoom"
    | "commandPalette.toggle"
    | "filePicker.toggle"
    | "projectSearch.toggle"
    | "usage.open"
    | "theme.select"
    | "appearance.cycle"
    | "themeEditor.toggle"
    | "composer.stash"
    | "composer.sendAlternate"
    | "composer.sendBackground"
    | "composer.sendAndNewThread"
    | "composer.host"
    | "composer.cycleHost"
    | "composer.effort"
    | "composer.increaseEffort"
    | "composer.decreaseEffort"
    | "composer.mode"
    | "composer.workspace"
    | "composer.previousWorktree"
    | "composer.branch"
    | "chat.new"
    | "chat.newLocal"
    | "chat.newWithoutProject"
    | "chat.find"
    | "editor.openFavorite"
    | "usage.cost"
    | "usage.tokens"
    | "usage.limits"
    | "usage.period.day"
    | "usage.period.week"
    | "usage.period.month"
    | "usage.period.quarter"
    | "modelPicker.toggle"
    | "modelPicker.previousProvider"
    | "modelPicker.nextProvider"
    | "modelPicker.jump.1"
    | "modelPicker.jump.2"
    | "modelPicker.jump.3"
    | "modelPicker.jump.4"
    | "modelPicker.jump.5"
    | "modelPicker.jump.6"
    | "modelPicker.jump.7"
    | "modelPicker.jump.8"
    | "modelPicker.jump.9"
    | "thread.stop"
    | "thread.steerQueuedMessage"
    | "thread.editQueuedMessage"
    | "thread.previous"
    | "thread.next"
    | "thread.copyReference"
    | "thread.settle"
    | "thread.pin"
    | "thread.undo"
    | "thread.jump.1"
    | "thread.jump.2"
    | "thread.jump.3"
    | "thread.jump.4"
    | "thread.jump.5"
    | "thread.jump.6"
    | "thread.jump.7"
    | "thread.jump.8"
    | "thread.jump.9"
    | string;
  shortcut: ChatRecord4;
  whenAst?: ChatEvent10_Union_ | null;
};
type ChatRecord283 = {
  [key: string]: unknown;
  environment: ChatRecord2;
  auth: ChatRecord3;
  cwd: string;
  keybindingsConfigPath: string;
  keybindings: Array<ChatRecord282 | null>;
  issues: Array<
    | (
        | { [key: string]: unknown; kind: "keybindings.malformed-config"; message: string }
        | ChatRecord6
      )
    | null
  >;
  providers: Array<ChatRecord25 | null>;
  availableEditors: Array<
    | "cursor"
    | "trae"
    | "kiro"
    | "vscode"
    | "vscode-insiders"
    | "vscodium"
    | "zed"
    | "antigravity"
    | "idea"
    | "aqua"
    | "clion"
    | "datagrip"
    | "dataspell"
    | "goland"
    | "phpstorm"
    | "pycharm"
    | "rider"
    | "rubymine"
    | "rustrover"
    | "webstorm"
    | "file-manager"
    | null
  >;
  remoteOpenTargets?: Array<{
    [key: string]: unknown;
    kind: "tailscale" | "mdns";
    host: string;
  } | null>;
  directEndpoints?: Array<{
    [key: string]: unknown;
    kind: "lan" | "tailnet";
    httpBaseUrl: string;
  } | null>;
  observability: ChatRecord26;
  settings: ChatRecord42;
  shellResumeCompletionMarker?: boolean;
  shellRevealInFileManager?: boolean;
  shellRevealInFileManagerKind?: "finder" | "file-explorer" | "files";
  threadResumeCompletionMarker?: boolean;
  threadSnapshotPagination?: boolean;
  reasoningMessages?: boolean;
  threadFind?: boolean;
  threadFindProgressive?: boolean;
  scratchWorkspaceRoot?: string;
  newProjectsRoot?: string;
  environmentThemes?: Array<ChatRecord44> | null;
  usageLimitSources?: Array<ChatRecord46 | null> | null;
};
type ChatRecord284 = {
  [key: string]: unknown;
  keybindings: Array<ChatRecord282 | null>;
  issues: Array<
    | (
        | { [key: string]: unknown; kind: "keybindings.malformed-config"; message: string }
        | ChatRecord6
      )
    | null
  >;
};
type ChatRecord285 = {
  [key: string]: unknown;
  version: 1;
  type: "providerStatuses";
  payload: { [key: string]: unknown; providers: Array<ChatRecord25 | null> };
};
type ChatRecord286 = {
  [key: string]: unknown;
  version: 1;
  type: "settingsUpdated";
  payload: { [key: string]: unknown; settings: ChatRecord42 };
};
type ChatRecord287 = {
  [key: string]: unknown;
  version: 1;
  type: "environmentThemesUpdated";
  payload: { [key: string]: unknown; themes: Array<ChatRecord44> };
};
type ChatRecord288 = {
  [key: string]: unknown;
  version: 1;
  type: "usageLimitSourcesUpdated";
  payload: { [key: string]: unknown; sources: Array<ChatRecord46 | null> };
};
type ChatRecord289 = {
  [key: string]: unknown;
  type?: "image";
  name: string;
  mimeType: "image/gif" | "image/jpeg" | "image/png" | "image/webp";
  sizeBytes: number;
};
type ChatRecord290 = {
  [key: string]: unknown;
  attachmentId: string;
  relativeUrl: string;
  expiresAt: number | "Infinity" | "-Infinity" | "NaN";
};
type ChatRecord291 = {
  [key: string]: unknown;
  _tag: "attachment";
  attachmentId: string;
  fileName?: string;
  mimeType?: string;
  disposition?: "inline" | "attachment";
  renderIntent?: "mcp-app";
};
type ChatRecord292 = {
  [key: string]: unknown;
  _tag: "tool-output-image";
  threadId: string;
  itemId: string;
  index: number;
};
type ChatRecord293 = {
  [key: string]: unknown;
  _tag: "native-app-icon";
  app:
    | { [key: string]: unknown; _tag: "app-id"; appId: string }
    | { [key: string]: unknown; _tag: "display-name"; displayName: string };
};
type ChatRecord294 = {
  [key: string]: unknown;
  resource:
    | { [key: string]: unknown; _tag: "workspace-file"; threadId: string; path: string }
    | { [key: string]: unknown; _tag: "media-file"; threadId: string; path: string }
    | { [key: string]: unknown; _tag: "draft-workspace-file"; cwd: string; path: string }
    | ChatRecord291
    | ChatRecord292
    | { [key: string]: unknown; _tag: "project-favicon"; cwd: string; path?: string | null }
    | ChatRecord293
    | { [key: string]: unknown; _tag: "github-media"; cwd: string; url: string };
};
type ChatRecord295 = {
  [key: string]: unknown;
  relativeUrl: string;
  expiresAt: number | "Infinity" | "-Infinity" | "NaN";
  sourcePath?: string | null;
  imageDimensions?: { [key: string]: unknown; width: number; height: number } | null;
};
type ChatRecord296 = {
  [key: string]: unknown;
  role: string;
  name?: string;
  value?: string;
  description?: string;
  bounds: { [key: string]: unknown; x: number; y: number; width: number; height: number } | null;
  state?: ChatRecord66;
  actions?: Array<string>;
  children: Array<ChatOutput13_Objects_>;
};
type ChatRecord297 = {
  [key: string]: unknown;
  format: "element-tree";
  coordinateSpace: "captured-image";
  imageSize: { [key: string]: unknown; width: number; height: number };
  truncated: boolean;
  root: ChatOutput13_Objects_;
};
type ChatRecord298 = {
  [key: string]: unknown;
  kind: "snap-shot";
  capturedAt: string;
  appName: string;
  windowTitle: string;
  accessibleText?: string | null;
  accessibility?:
    | (
        | { [key: string]: unknown; format: "flat-text"; text: string; truncated: boolean }
        | ChatRecord297
      )
    | null;
  appIdentifier?: string | null;
  appIconDataUrl?: string | null;
};
type ChatRecord299 = {
  [key: string]: unknown;
  type: "image";
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  source?: ChatRecord298 | null;
  claimedUploadId?: string | null;
};
type ChatRecord300 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  type: "user_message";
  messageId: string;
  scheduledTaskId?: string | null;
  senderThreadId?: string | null;
  inputIntent: "turn_start" | "queued_turn" | "steer" | "promoted_queued_to_steer";
  text: string;
  context?: { [key: string]: unknown; totProjectContext?: string; version: 1; records: Array<unknown> } | null;
  attachments: Array<ChatRecord299 | ChatRecord126 | ChatRecord127>;
};
type ChatRecord301 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "assistant_message";
  phase?: "commentary" | "partial_answer" | "final_answer" | null;
  messageId: string;
  text: string;
  attachments?: Array<ChatRecord299 | ChatRecord126 | ChatRecord127> | null;
  streaming: boolean;
};
type ChatRecord302 = {
  [key: string]: unknown;
  requestId: string;
  questionTextById?: { [key: string]: string } | null;
  answers: { [key: string]: unknown };
  attachmentsByQuestionId: { [key: string]: Array<ChatRecord299 | ChatRecord126> };
};
type ChatRecord303 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "user_input_request";
  requestId: string;
  questions: Array<ChatRecord141>;
  questionAnswer?: ChatRecord302 | null;
  responseMode?: "message" | null;
};
type ChatRecord304 = {
  [key: string]: unknown;
  item:
    | (
        | ChatRecord135
        | ChatRecord300
        | ChatRecord301
        | ChatRecord138
        | ChatRecord139
        | ChatRecord140
        | ChatRecord303
        | ChatRecord145
        | ChatRecord146
        | ChatRecord148
        | ChatRecord150
        | ChatRecord152
        | ChatRecord153
        | ChatRecord154
        | ChatRecord155
        | ChatRecord156
        | ChatRecord159
        | ChatRecord160
        | ChatRecord161
        | ChatRecord162
        | ChatRecord163
        | ChatRecord164
        | ChatRecord165
        | ChatRecord166
      )
    | null;
};
type ChatRecord305 = {
  [key: string]: unknown;
  kind: "replace" | "append";
  text: string;
  truncated: boolean;
  running: boolean;
};
type ChatRecord306 = {
  [key: string]: unknown;
  _tag: "preset";
  width: number;
  height: number;
  presetId:
    | "iphone-se"
    | "iphone-xr"
    | "iphone-12-pro"
    | "iphone-14-pro-max"
    | "pixel-7"
    | "samsung-galaxy-s8-plus"
    | "samsung-galaxy-s20-ultra"
    | "ipad-mini"
    | "ipad-air"
    | "ipad-pro"
    | "surface-pro-7"
    | "surface-duo"
    | "galaxy-z-fold-5"
    | "asus-zenbook-fold"
    | "samsung-galaxy-a51-71"
    | "nest-hub"
    | "nest-hub-max"
    | "desktop-1920x1080"
    | "desktop-1440x900"
    | "laptop-1366x768"
    | "laptop-1280x800"
    | "ipad-pro-11"
    | "iphone-15-pro"
    | "pixel-8"
    | "galaxy-s24";
};
type ChatRecord307 = {
  [key: string]: unknown;
  threadId: string;
  url?: string | null;
  viewport?:
    | (
        | { [key: string]: unknown; _tag: "fill" }
        | { [key: string]: unknown; _tag: "freeform"; width: number; height: number }
        | ChatRecord306
      )
    | null;
  profileId?: string | null;
  runtime?: "desktop" | "server" | null;
  desktopRequired?: boolean | null;
  reveal?: boolean | null;
};
type ChatRecord308 = {
  [key: string]: unknown;
  _tag: "LoadFailed";
  url: string;
  title: string;
  code: number;
  description: string;
  download?: { [key: string]: unknown; id: string; fileName: string } | null;
};
type ChatRecord309 = {
  [key: string]: unknown;
  threadId: string;
  tabId: string;
  navStatus:
    | { [key: string]: unknown; _tag: "Idle" }
    | { [key: string]: unknown; _tag: "Loading"; url: string; title: string }
    | { [key: string]: unknown; _tag: "Success"; url: string; title: string }
    | ChatRecord308;
  canGoBack: boolean;
  canGoForward: boolean;
  viewport?:
    | (
        | { [key: string]: unknown; _tag: "fill" }
        | { [key: string]: unknown; _tag: "freeform"; width: number; height: number }
        | ChatRecord306
      )
    | null;
  colorScheme?: "system" | "light" | "dark" | null;
  systemColorScheme?: "light" | "dark" | null;
  zoomFactor?:
    | 0.25
    | 0.33
    | 0.5
    | 0.67
    | 0.75
    | 0.8
    | 0.9
    | 1
    | 1.1
    | 1.25
    | 1.5
    | 1.75
    | 2
    | 2.5
    | 3
    | 4
    | 5
    | null;
  profileId?: string | null;
  runtime?: "desktop" | "server" | null;
  desktopRequired?: boolean | null;
  automationOwner?: string | null;
  reveal?: boolean | null;
  revealRequest?: { [key: string]: unknown; id: string; force: boolean } | null;
  updatedAt: string;
};
type ChatRecord310 = {
  [key: string]: unknown;
  threadId: string;
  tabId: string;
  url: string;
  resolvedTitle?: string | null;
};
type ChatRecord311 = {
  [key: string]: unknown;
  threadId: string;
  tabId: string;
  colorScheme?: "system" | "light" | "dark" | null;
  systemColorScheme?: "light" | "dark" | null;
  zoomFactor?:
    | 0.25
    | 0.33
    | 0.5
    | 0.67
    | 0.75
    | 0.8
    | 0.9
    | 1
    | 1.1
    | 1.25
    | 1.5
    | 1.75
    | 2
    | 2.5
    | 3
    | 4
    | 5
    | null;
  hardReload?: boolean | null;
  clear?: "cookies" | "cache" | null;
};
type ChatRecord312 = {
  [key: string]: unknown;
  sessions: Array<ChatRecord309>;
  serverEpoch: string;
  revision: number;
};
type ChatRecord313 = {
  [key: string]: unknown;
  threadId: string;
  tabId: string;
  createdAt: string;
  serverEpoch: string;
  revision: number;
  type: "opened";
  snapshot: ChatRecord309;
};
type ChatRecord314 = {
  [key: string]: unknown;
  threadId: string;
  tabId: string;
  createdAt: string;
  serverEpoch: string;
  revision: number;
  type: "navigated";
  snapshot: ChatRecord309;
};
type ChatRecord315 = {
  [key: string]: unknown;
  threadId: string;
  tabId: string;
  createdAt: string;
  serverEpoch: string;
  revision: number;
  type: "resized";
  snapshot: ChatRecord309;
  request?: {
    [key: string]: unknown;
    hardReload?: boolean | null;
    clear?: "cookies" | "cache" | null;
  } | null;
};
type ChatRecord316 = {
  [key: string]: unknown;
  threadId: string;
  tabId: string;
  createdAt: string;
  serverEpoch: string;
  revision: number;
  type: "failed";
  url: string;
  title: string;
  code: number;
  description: string;
  download?: { [key: string]: unknown; id: string; fileName: string } | null;
};
type ChatRecord317 = {
  [key: string]: unknown;
  threadId: string;
  tabId: string;
  createdAt: string;
  serverEpoch: string;
  revision: number;
  type: "closed";
};
type ChatRecord318 = {
  [key: string]: unknown;
  role: string;
  name?: string;
  value?: string;
  description?: string;
  bounds: { [key: string]: unknown; x: number; y: number; width: number; height: number } | null;
  state?: ChatRecord66;
  actions?: Array<string>;
  children: Array<ChatInput24_Objects_>;
};
type ChatRecord319 = {
  [key: string]: unknown;
  format: "element-tree";
  coordinateSpace: "captured-image";
  imageSize: { [key: string]: unknown; width: number; height: number };
  truncated: boolean;
  root: ChatInput24_Objects_;
};
type ChatRecord320 = {
  [key: string]: unknown;
  kind: "snap-shot";
  capturedAt: string;
  appName: string;
  windowTitle: string;
  accessibleText?: string | null;
  accessibility?:
    | (
        | { [key: string]: unknown; format: "flat-text"; text: string; truncated: boolean }
        | ChatRecord319
      )
    | null;
  appIdentifier?: string | null;
  appIconDataUrl?: string | null;
};
type ChatRecord321 = {
  [key: string]: unknown;
  type: "image";
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  source?: ChatRecord320 | null;
  claimedUploadId?: string | null;
};
type ChatRecord322 = {
  [key: string]: unknown;
  messageId?: string | null;
  text: string;
  context?: { [key: string]: unknown; totProjectContext?: string; version: 1; records: Array<unknown> } | null;
  attachments: Array<ChatRecord321 | ChatRecord126 | ChatRecord127>;
};
type ChatRecord323 = {
  [key: string]: unknown;
  commandId: string;
  creationSource?: "web" | "mobile" | "mcp" | "provider" | "server" | null;
  threadId?: string | null;
  reuseExistingThread?: boolean | null;
  projectId: string;
  title: string;
  generateTitle?: boolean | null;
  modelSelection: ChatRecord31;
  runtimeMode: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
  interactionMode: "default" | "plan";
  workspaceStrategy:
    | { [key: string]: unknown; type: "root"; branch?: string | null }
    | ChatRecord81
    | ChatRecord82;
  initialMessage?: ChatRecord322 | null;
};
type ChatRecord324 = {
  [key: string]: unknown;
  role: string;
  name?: string;
  value?: string;
  description?: string;
  bounds: { [key: string]: unknown; x: number; y: number; width: number; height: number } | null;
  state?: ChatRecord66;
  actions?: Array<string>;
  children: Array<ChatOutput24_Objects_>;
};
type ChatRecord325 = {
  [key: string]: unknown;
  format: "element-tree";
  coordinateSpace: "captured-image";
  imageSize: { [key: string]: unknown; width: number; height: number };
  truncated: boolean;
  root: ChatOutput24_Objects_;
};
type ChatRecord326 = {
  [key: string]: unknown;
  kind: "snap-shot";
  capturedAt: string;
  appName: string;
  windowTitle: string;
  accessibleText?: string | null;
  accessibility?:
    | (
        | { [key: string]: unknown; format: "flat-text"; text: string; truncated: boolean }
        | ChatRecord325
      )
    | null;
  appIdentifier?: string | null;
  appIconDataUrl?: string | null;
};
type ChatRecord327 = {
  [key: string]: unknown;
  type: "image";
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  source?: ChatRecord326 | null;
  claimedUploadId?: string | null;
};
type ChatRecord328 = {
  [key: string]: unknown;
  notification?: ChatRecord122 | null;
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  scheduledTaskId?: string | null;
  senderThreadId?: string | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  role: "user" | "assistant" | "system";
  text: string;
  context?: { [key: string]: unknown; totProjectContext?: string; version: 1; records: Array<unknown> } | null;
  attachments: Array<ChatRecord327 | ChatRecord126 | ChatRecord127>;
  streaming: boolean;
  createdAt: string;
  updatedAt: string;
  delegatedCompletion?: {
    [key: string]: unknown;
    parentRunId: string;
    generation: number;
    taskIds: Array<string>;
  } | null;
};
type ChatRecord329 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  createdBy: "user" | "agent" | "system";
  creationSource: "web" | "mobile" | "mcp" | "provider" | "server";
  type: "user_message";
  messageId: string;
  scheduledTaskId?: string | null;
  senderThreadId?: string | null;
  inputIntent: "turn_start" | "queued_turn" | "steer" | "promoted_queued_to_steer";
  text: string;
  context?: { [key: string]: unknown; totProjectContext?: string; version: 1; records: Array<unknown> } | null;
  attachments: Array<ChatRecord327 | ChatRecord126 | ChatRecord127>;
};
type ChatRecord330 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "assistant_message";
  phase?: "commentary" | "partial_answer" | "final_answer" | null;
  messageId: string;
  text: string;
  attachments?: Array<ChatRecord327 | ChatRecord126 | ChatRecord127> | null;
  streaming: boolean;
};
type ChatRecord331 = {
  [key: string]: unknown;
  requestId: string;
  questionTextById?: { [key: string]: string } | null;
  answers: { [key: string]: unknown };
  attachmentsByQuestionId: { [key: string]: Array<ChatRecord327 | ChatRecord126> };
};
type ChatRecord332 = {
  [key: string]: unknown;
  toolNonExecutionKind?: string | null;
  toolSurface?: "browser" | "computer" | null;
  toolIcon?:
    | (
        | ChatRecord132
        | ChatRecord133
        | {
            [key: string]: unknown;
            _tag: "themed-logo";
            logoUrl: string;
            logoUrlDark?: string | null;
          }
      )
    | null;
  toolSource?: ChatRecord134 | null;
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  providerThreadId: string | null;
  providerTurnId: string | null;
  nativeItemRef: ChatRecord85 | null;
  parentItemId: string | null;
  ordinal: number;
  status:
    | "idle"
    | "pending"
    | "running"
    | "waiting"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  type: "user_input_request";
  requestId: string;
  questions: Array<ChatRecord141>;
  questionAnswer?: ChatRecord331 | null;
  responseMode?: "message" | null;
};
type ChatRecord333 = {
  [key: string]: unknown;
  position: number;
  visibility: "local" | "inherited" | "synthetic";
  sourceThreadId: string;
  sourceItemId: string;
  item:
    | ChatRecord135
    | ChatRecord329
    | ChatRecord330
    | ChatRecord138
    | ChatRecord139
    | ChatRecord140
    | ChatRecord332
    | ChatRecord145
    | ChatRecord146
    | ChatRecord148
    | ChatRecord150
    | ChatRecord152
    | ChatRecord153
    | ChatRecord154
    | ChatRecord155
    | ChatRecord156
    | ChatRecord159
    | ChatRecord160
    | ChatRecord161
    | ChatRecord162
    | ChatRecord163
    | ChatRecord164
    | ChatRecord165
    | ChatRecord166
    | { [key: string]: unknown; type: string };
};
type ChatRecord334 = {
  [key: string]: unknown;
  thread: ChatRecord78;
  runs: Array<ChatRecord83>;
  attempts: Array<ChatRecord84>;
  nodes: Array<ChatRecord86>;
  subagents: Array<ChatRecord91>;
  providerSessions: Array<ChatRecord104>;
  providerThreads: Array<ChatRecord114>;
  providerTurns: Array<ChatRecord118>;
  runtimeRequests: Array<ChatRecord119>;
  messages: Array<ChatRecord328>;
  plans: Array<ChatRecord129 | ChatRecord131>;
  turnItems: Array<
    | ChatRecord135
    | ChatRecord329
    | ChatRecord330
    | ChatRecord138
    | ChatRecord139
    | ChatRecord140
    | ChatRecord332
    | ChatRecord145
    | ChatRecord146
    | ChatRecord148
    | ChatRecord150
    | ChatRecord152
    | ChatRecord153
    | ChatRecord154
    | ChatRecord155
    | ChatRecord156
    | ChatRecord159
    | ChatRecord160
    | ChatRecord161
    | ChatRecord162
    | ChatRecord163
    | ChatRecord164
    | ChatRecord165
    | ChatRecord166
    | { [key: string]: unknown; type: string }
  >;
  checkpointScopes: Array<ChatRecord167>;
  checkpoints: Array<ChatRecord168>;
  contextHandoffs: Array<ChatRecord172>;
  contextTransfers: Array<ChatRecord174>;
  visibleTurnItems: Array<ChatRecord333>;
  updatedAt: string;
};
type ChatRecord335 = {
  [key: string]: unknown;
  projectId: string;
  threadId: string;
  commandId: string;
  messageId: string;
  text: string;
  attachments?: Array<ChatRecord125 | ChatRecord126 | ChatRecord127> | null;
  mode: "auto" | "queue" | "steer" | "restart" | "steer_or_start";
  targetRunId?: string | null;
  resumeRunId?: string | null;
  resumeQueuedRunIds?: Array<string> | null;
  senderThreadId?: string | null;
  modelSelection?: ChatRecord31 | null;
};
type ChatRecord336 = {
  [key: string]: unknown;
  threadId: string;
  messageId: string;
  runId: string;
  status:
    | "preparing"
    | "queued"
    | "starting"
    | "running"
    | "waiting"
    | "completed"
    | "interrupted"
    | "failed"
    | "cancelled"
    | "rolled_back";
  delivery: "started" | "queued" | "steered" | "restarted";
  taskId?: string | null;
  queueHeld?: boolean | null;
};
type ChatRecord337 = {
  [key: string]: unknown;
  sinceDay: string;
  untilDay: string;
  timeZone: string;
  resolution?: "day" | "hour" | null;
  sinceTime?: string | null;
  untilTime?: string | null;
  awaitRefresh?: boolean | null;
};
type ChatRecord338 = {
  [key: string]: unknown;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  reasoningTokens: number;
};
type ChatRecord339 = {
  [key: string]: unknown;
  input: number | "Infinity" | "-Infinity" | "NaN";
  cacheRead: number | "Infinity" | "-Infinity" | "NaN";
  cacheWrite: number | "Infinity" | "-Infinity" | "NaN";
  output: number | "Infinity" | "-Infinity" | "NaN";
};
type ChatRecord340 = {
  [key: string]: unknown;
  day: string;
  hourStart?: string | null;
  provider: "claude" | "codex" | "grok" | "cursor" | "opencode" | "antigravity" | "pi";
  model: string;
  sourcePath?: string | null;
  totals: ChatRecord338;
  costUsd: number | "Infinity" | "-Infinity" | "NaN";
  cacheSavingsUsd: number | "Infinity" | "-Infinity" | "NaN";
  categoryCostUsd?: ChatRecord339 | null;
  fastCostUsd?: (number | "Infinity" | "-Infinity" | "NaN") | null;
  ultrafastCostUsd?: (number | "Infinity" | "-Infinity" | "NaN") | null;
  speedPremiumUsd?: (number | "Infinity" | "-Infinity" | "NaN") | null;
  costSource: "providerReported" | "modelPriced" | "unpriced";
  records: number;
  unpricedRecords: number;
  sessions: number;
};
type ChatRecord341 = {
  [key: string]: unknown;
  hostId: string;
  provider: "claude" | "codex" | "grok" | "cursor" | "opencode" | "antigravity" | "pi";
  resolvedHomePath: string;
  volumeId: string;
};
type ChatRecord342 = {
  [key: string]: unknown;
  fingerprint: ChatRecord341;
  status: "ok" | "missing" | "partial" | "failed";
  scannedFiles: number;
  skippedFiles: number;
  malformedRecords: number;
  distinctSessions: number;
  message: string | null;
  action?: "enableCursorKeychain";
  refreshing?: true;
};
type ChatRecord343 = {
  [key: string]: unknown;
  status: "fresh" | "cached" | "unavailable";
  source: string;
  fetchedAt: string | null;
  knownModels: number;
};
type ChatRecord344 = {
  [key: string]: unknown;
  contractVersion: number | "Infinity" | "-Infinity" | "NaN";
  readAt: string;
  timeZone: string;
  sinceDay: string;
  untilDay: string;
  buckets: Array<ChatRecord340 | null>;
  sources: Array<ChatRecord342 | null>;
  pricing: ChatRecord343;
  scanDurationMs: number;
};
type ChatRecord345 = {
  [key: string]: unknown;
  outcome: "reset" | "nothingToReset" | "noCredit" | "alreadyRedeemed";
  warning?: string | null;
};
type ChatRecord346 = {
  [key: string]: unknown;
  threadId: string;
  terminalId: string;
  cwd: string;
  worktreePath?: (string | null) | null;
  cols?: number | null;
  rows?: number | null;
  env?: { [key: string]: unknown } | null;
  providerInstanceId?: string | null;
};
type ChatRecord347 = {
  [key: string]: unknown;
  threadId: string;
  terminalId: string;
  cwd: string;
  worktreePath: string | null;
  status: "starting" | "running" | "exited" | "error";
  pid: number | null;
  history: string;
  exitCode: number | null;
  exitSignal: number | null;
  label: string;
  updatedAt: string;
  sequence?: number | null;
};
type ChatRecord348 = {
  [key: string]: unknown;
  threadId: string;
  terminalId?: string | null;
  deleteHistory?: boolean | null;
  ifPid?: number | null;
  ifUpdatedAt?: string | null;
};
type ChatRecord349 = {
  [key: string]: unknown;
  threadId: string;
  terminalId: string;
  sequence?: number | null;
  type: "output";
  data: string;
};
type ChatRecord350 = {
  [key: string]: unknown;
  threadId: string;
  terminalId: string;
  sequence?: number | null;
  type: "exited";
  exitCode: number | null;
  exitSignal: number | null;
};
type ChatRecord351 = {
  [key: string]: unknown;
  threadId: string;
  terminalId: string;
  sequence?: number | null;
  type: "closed";
};
type ChatRecord352 = {
  [key: string]: unknown;
  threadId: string;
  terminalId: string;
  sequence?: number | null;
  type: "error";
  message: string;
};
type ChatRecord353 = {
  [key: string]: unknown;
  threadId: string;
  terminalId: string;
  sequence?: number | null;
  type: "cleared";
};
type ChatRecord354 = {
  [key: string]: unknown;
  threadId: string;
  terminalId: string;
  sequence?: number | null;
  type: "restarted";
  snapshot: ChatRecord347;
};
type ChatRecord355 = {
  [key: string]: unknown;
  threadId: string;
  terminalId: string;
  sequence?: number | null;
  type: "activity";
  hasRunningSubprocess: boolean;
  label: string;
};
type ChatRecord356 = {
  [key: string]: unknown;
  threadId: string;
  terminalId: string;
  cwd: string;
  worktreePath: string | null;
  status: "starting" | "running" | "exited" | "error";
  pid: number | null;
  exitCode: number | null;
  exitSignal: number | null;
  hasRunningSubprocess: boolean;
  label: string;
  updatedAt: string;
};
type ChatRecord357 = {
  [key: string]: unknown;
  threadId: string;
  terminalId: string;
  cwd: string;
  worktreePath?: (string | null) | null;
  cols: number;
  rows: number;
  env?: { [key: string]: unknown } | null;
  providerInstanceId?: string | null;
};
type ChatRecord358 = {
  [key: string]: unknown;
  driver: string;
  operationId: string | null;
  phase: "idle" | "downloading" | "extracting" | "verifying" | "succeeded" | "failed" | "cancelled";
  downloadedBytes: number;
  totalBytes: number | null;
  version: string | null;
  installedVersion: string | null;
  executablePath?: string | null;
  source?: "managed" | "local" | null;
  canRemove: boolean;
  message: string | null;
};
type ChatRecord359 = {
  [key: string]: unknown;
  instanceId: string;
  methodId?: string;
  returnUrl?: string;
  callbackMode?: "server" | "client";
};
type ChatRecord360 = {
  [key: string]: unknown;
  id: string;
  accountEmail?: string | null;
  name: string;
  description: string | null;
  type: "agent" | "terminal" | "credentials";
};
type ChatRecord361 = {
  [key: string]: unknown;
  instanceId: string;
  phase: "idle" | "starting" | "waiting" | "verifying" | "succeeded" | "failed" | "cancelled";
  flowId: string | null;
  authorizationUrl: string | null;
  expiresAt: string | null;
  message: string | null;
  methods?: Array<ChatRecord360 | null>;
  interaction?: unknown;
  credentialOwner?: unknown;
};
type ChatRecord362 = {
  [key: string]: unknown;
  platform: "ios" | "android";
  available: boolean;
  reason?: string | null;
};
type ChatRecord363 = {
  [key: string]: unknown;
  requiredVersion: string;
  installedVersions: Array<string>;
  runningVersion: string | null;
};
type ChatRecord364 = {
  [key: string]: unknown;
  id: string;
  kind: "local" | "ssh";
  label: string;
  platforms: Array<ChatRecord362>;
  tools?: { [key: string]: unknown; hub: ChatRecord363; agent: ChatRecord363 } | null;
  toolInspectionError?: string | null;
  hubInstalled: boolean;
  agentDeviceInstalled: boolean;
};
type ChatRecord365 = {
  [key: string]: unknown;
  enabled?: boolean | null;
  agentAccessEnabled?: boolean | null;
  onboardingCompleted?: boolean | null;
};
type ChatRecord366 = {
  [key: string]: unknown;
  status: "disabled" | "idle" | "installing" | "starting" | "ready" | "failed";
  detail?: string | null;
};
type ChatRecord367 = {
  [key: string]: unknown;
  hostId: string;
  id: string;
  platform: "ios" | "android";
  name: string;
  version: string;
  booted: boolean;
  physical: boolean;
};
type ChatRecord368 = {
  [key: string]: unknown;
  threadId: string;
  hostId: string;
  deviceId: string;
  platform: "ios" | "android";
  openedAt: string;
  openedBy?: ("user" | "agent") | null;
};
type ChatRecord369 = {
  [key: string]: unknown;
  hostId: string;
  id: string;
  platform: "ios" | "android";
  name: string;
  version: string;
  booted: boolean;
  physical: boolean;
  threadId: string;
};
type ChatRecord370 = {
  [key: string]: unknown;
  supportsHostRetry?: boolean | null;
  supportsToolUpdate?: boolean | null;
  supportsToolInspection?: boolean | null;
  hosts: Array<ChatRecord364>;
  hostStatus: "disabled" | "idle" | "installing" | "starting" | "ready" | "failed";
  hostStatusDetail?: string | null;
  iosRuntimeSetup?: { [key: string]: "checking" | "installing" | "verifying" | "ready" } | null;
  hostStatuses: { [key: string]: ChatRecord366 };
  devices: Array<ChatRecord367>;
  sessions: Array<ChatRecord368>;
  bootingDevices?: Array<ChatRecord369> | null;
  onboardingCompleted: boolean;
  agentAccessEnabled: boolean;
  hubBasePath: string;
  revision: number;
};
type ChatRecord371 = {
  [key: string]: unknown;
  updateTool?: "hub" | "agent" | null;
  inspectOnly?: boolean | null;
  retryHostId?: string | null;
};
type ChatRecord372 = {
  [key: string]: unknown;
  threadId: string;
  hostId?: string | null;
  deviceId: string;
  platform: "ios" | "android";
  boot?: boolean | null;
  openedBy?: ("user" | "agent") | null;
};
type ChatRecord373 = {
  [key: string]: unknown;
  hostId?: string | null;
  threadId: string;
  deviceId?: string | null;
  openedAt?: string | null;
  shutdown?: boolean | null;
};
export type ChatInput0 = Exclude<JsonValue, null>;
type ChatOutput0_Union_ =
  | { [key: string]: unknown; type: "identifier"; name: string }
  | { [key: string]: unknown; type: "not"; node: ChatOutput0_Union_ }
  | { [key: string]: unknown; type: "and"; left: ChatOutput0_Union_; right: ChatOutput0_Union_ }
  | { [key: string]: unknown; type: "or"; left: ChatOutput0_Union_; right: ChatOutput0_Union_ };
export type ChatOutput0 = ChatRecord47;
export type ChatInput1 = {
  [key: string]: unknown;
  message: string;
  cwd: string;
  projectId?: string | null;
};
export type ChatOutput1 = { [key: string]: unknown; title: string };
export type ChatInput2 = ChatRecord48;
export type ChatOutput2 = { [key: string]: unknown; providers: Array<ChatRecord25 | null> };
export type ChatInput3 = ChatRecord57;
export type ChatOutput3 = ChatRecord42;
export type ChatInput4 = ChatRecord58 | ChatRecord61 | ChatRecord62;
export type ChatOutput4 = ChatRecord65;
export type ChatInput5 = {
  [key: string]: unknown;
  threadId: string;
  includeRunId?: string;
  projectBotMessageIds?: Array<string>;
  projectBotAssignmentRunId?: string;
  recoverProjectBotCompletions?: boolean;
  contextMeterOnly?: boolean;
};
type ChatOutput5_Objects_ = ChatRecord67;
export type ChatOutput5 = ChatRecord176 & { projectBotAssignmentThroughRunId?: string };
type ChatInput6_Objects_ = ChatRecord177;
export type ChatInput6 =
  | ChatRecord179
  | { [key: string]: unknown; type: "thread.archive"; commandId: string; threadId: string }
  | { [key: string]: unknown; type: "thread.unarchive"; commandId: string; threadId: string }
  | ChatRecord180
  | ChatRecord181
  | ChatRecord182
  | ChatRecord183
  | ChatRecord184
  | ChatRecord185
  | ChatRecord186
  | ChatRecord187
  | { [key: string]: unknown; type: "thread.unpin"; commandId: string; threadId: string }
  | ChatRecord188
  | ChatRecord189
  | ChatRecord190
  | { [key: string]: unknown; type: "thread.mark-unread"; commandId: string; threadId: string }
  | ChatRecord192
  | ChatRecord193
  | ChatRecord194
  | ChatRecord195
  | ChatRecord197
  | ChatRecord199
  | ChatRecord200
  | ChatRecord201
  | ChatRecord202
  | ChatRecord203
  | ChatRecord204
  | ChatRecord209
  | ChatRecord210
  | ChatRecord211
  | ChatRecord212
  | ChatRecord213
  | ChatRecord214
  | ChatRecord215
  | ChatRecord216
  | ChatRecord217
  | ChatRecord218
  | { [key: string]: unknown; type: "queue.hold"; commandId: string; threadId: string }
  | { [key: string]: unknown; type: "queue.resume"; commandId: string; threadId: string }
  | ChatRecord219
  | ChatRecord220
  | ChatRecord221
  | ChatRecord222
  | ChatRecord223
  | ChatRecord224
  | ChatRecord225
  | ChatRecord226
  | ChatRecord227
  | ChatRecord228
  | ChatRecord229
  | ChatRecord230
  | ChatRecord231
  | ChatRecord232;
export type ChatOutput6 = { [key: string]: unknown; sequence: number };
export type ChatInput7 = ChatRecord233;
type ChatEvent7_Objects_ = ChatRecord234;
export type ChatEvent7 =
  | { [key: string]: unknown; kind: "changed"; sequence: number }
  | { [key: string]: unknown; kind: "synchronized" }
  | ChatRecord245
  | ChatRecord271
  | ChatRecord272;
export type ChatInput8 = { [key: string]: unknown; threadId: string };
export type ChatEvent8 = { [key: string]: unknown; runId: string; text: string } | null;
export type ChatInput9 = {
  [key: string]: unknown;
  projectSnapshot?: { [key: string]: unknown; projectId: string; leadThreadId: string };
  projectsOnly?: boolean;
  afterSequence?: number;
  requestCompletionMarker?: boolean;
};
export type ChatEvent9 =
  | { [key: string]: unknown; kind: "synchronized" }
  | ChatRecord278
  | { [key: string]: unknown; kind: "project.updated"; sequence: number; project: ChatRecord276 }
  | { [key: string]: unknown; kind: "project.removed"; sequence: number; projectId: string }
  | ChatRecord279
  | ChatRecord280;
export type ChatInput10 = ChatRecord281;
type ChatEvent10_Union_ =
  | { [key: string]: unknown; type: "identifier"; name: string }
  | { [key: string]: unknown; type: "not"; node: ChatEvent10_Union_ }
  | { [key: string]: unknown; type: "and"; left: ChatEvent10_Union_; right: ChatEvent10_Union_ }
  | { [key: string]: unknown; type: "or"; left: ChatEvent10_Union_; right: ChatEvent10_Union_ };
export type ChatEvent10 =
  | { [key: string]: unknown; version: 1; type: "snapshot"; config: ChatRecord283 }
  | { [key: string]: unknown; version: 1; type: "keybindingsUpdated"; payload: ChatRecord284 }
  | ChatRecord285
  | ChatRecord286
  | ChatRecord287
  | ChatRecord288;
export type ChatInput11 =
  | ChatRecord289
  | { [key: string]: unknown; type: "file"; name: string; mimeType: string; sizeBytes: number };
export type ChatOutput11 = ChatRecord290;
export type ChatInput12 = ChatRecord294;
export type ChatOutput12 = ChatRecord295;
export type ChatInput13 = {
  [key: string]: unknown;
  threadId: string;
  itemId: string;
  revision?: string | null;
};
type ChatOutput13_Objects_ = ChatRecord296;
export type ChatOutput13 = ChatRecord304;
export type ChatInput14 = { [key: string]: unknown; threadId: string; itemId: string };
export type ChatEvent14 = ChatRecord305;
export type ChatInput15 = {
  [key: string]: unknown;
  provider: string;
  targetVersion?: string;
  instanceId?: string;
};
export type ChatOutput15 = { [key: string]: unknown; providers: Array<ChatRecord25 | null> };
export type ChatInput16 = ChatRecord307;
export type ChatOutput16 = ChatRecord309;
export type ChatInput17 = ChatRecord310;
export type ChatOutput17 = ChatRecord309;
export type ChatInput18 = ChatRecord311;
export type ChatOutput18 = ChatRecord309;
export type ChatInput19 = { [key: string]: unknown; threadId: string; tabId: string };
export type ChatOutput19 = null;
export type ChatInput20 = { [key: string]: unknown; threadId: string; tabId?: string | null };
export type ChatOutput20 = null;
export type ChatInput21 = { [key: string]: unknown; threadId: string };
export type ChatOutput21 = ChatRecord312;
export type ChatInput22 = Exclude<JsonValue, null>;
export type ChatEvent22 =
  | ChatRecord313
  | ChatRecord314
  | ChatRecord315
  | ChatRecord316
  | ChatRecord317;
export type ChatInput23 = { [key: string]: unknown; threadId: string; instanceId: string };
export type ChatOutput23 = {
  [key: string]: unknown;
  status: "queued" | "unsupported" | "unavailable";
  message: string;
};
type ChatInput24_Objects_ = ChatRecord318;
export type ChatInput24 = ChatRecord323;
type ChatOutput24_Objects_ = ChatRecord324;
export type ChatOutput24 = {
  [key: string]: unknown;
  threadId: string;
  projection: ChatRecord334;
  resumed: boolean;
};
export type ChatInput25 = ChatRecord335;
export type ChatOutput25 = ChatRecord336;
export type ChatInput26 = ChatRecord337;
export type ChatOutput26 = ChatRecord344;
export type ChatInput27 = Exclude<JsonValue, null>;
export type ChatOutput27 = ChatRecord343;
export type ChatInput28 =
  | { [key: string]: unknown; instanceId: string }
  | { [key: string]: unknown; sourceId: string; accountId: string; creditId: string };
export type ChatOutput28 = ChatRecord345;
export type ChatInput29 = ChatRecord346;
export type ChatOutput29 = ChatRecord347;
export type ChatInput30 = {
  [key: string]: unknown;
  threadId: string;
  terminalId: string;
  data: string;
};
export type ChatOutput30 = null;
export type ChatInput31 = ChatRecord348;
export type ChatOutput31 = null;
export type ChatInput32 = { [key: string]: unknown; threadId: string; terminalId: string };
export type ChatEvent32 =
  | { [key: string]: unknown; type: "snapshot"; snapshot: ChatRecord347 }
  | ChatRecord349
  | ChatRecord350
  | ChatRecord351
  | ChatRecord352
  | ChatRecord353
  | ChatRecord354
  | ChatRecord355;
export type ChatInput33 = Exclude<JsonValue, null>;
export type ChatEvent33 =
  | { [key: string]: unknown; type: "snapshot"; terminals: Array<ChatRecord356> }
  | { [key: string]: unknown; type: "upsert"; terminal: ChatRecord356 }
  | { [key: string]: unknown; type: "remove"; threadId: string; terminalId: string };
export type ChatInput34 = ChatRecord357;
export type ChatOutput34 = ChatRecord347;
export type ChatInput35 = { [key: string]: unknown; instanceId: string };
export type ChatOutput35 = ChatRecord358;
export type ChatInput36 = { [key: string]: unknown; instanceId: string };
export type ChatEvent36 = ChatRecord358;
export type ChatInput37 = ChatRecord359;
export type ChatOutput37 = ChatRecord361;
export type ChatInput38 = {
  [key: string]: unknown;
  instanceId: string;
  flowId: string;
  callbackUrl: string;
};
export type ChatOutput38 = ChatRecord361;
export type ChatInput39 = { [key: string]: unknown; instanceId: string; flowId: string };
export type ChatOutput39 = ChatRecord361;
export type ChatInput40 = { [key: string]: unknown; instanceId: string };
export type ChatEvent40 = ChatRecord361;
export type ChatInput41 = Exclude<JsonValue, null>;
export type ChatOutput41 = ChatRecord42;
export type ChatInput42 = ChatRecord34;
export type ChatOutput42 = ChatRecord364;
export type ChatInput43 = ChatRecord365;
export type ChatOutput43 = ChatRecord370;
export type ChatInput44 = ChatRecord371;
export type ChatOutput44 = ChatRecord370;
export type ChatInput45 = ChatRecord372;
export type ChatOutput45 = ChatRecord368;
export type ChatInput46 = ChatRecord373;
export type ChatOutput46 = null;
export type ChatInput47 = Exclude<JsonValue, null>;
export type ChatEvent47 = ChatRecord370;
type ChatRecord375 = {
  [key: string]: unknown;
  taskId: string;
  runId: string;
  status:
    | "preparing"
    | "queued"
    | "starting"
    | "running"
    | "waiting"
    | "completed"
    | "interrupted"
    | "failed"
    | "cancelled"
    | "rolled_back";
  held: boolean;
  ownsRun: boolean;
};
export type ChatInput49 = { [key: string]: unknown; threadId: string; taskIds: Array<string> };
export type ChatOutput49 = Array<ChatRecord375>;
export type ChatMethods = {
  "server.getConfig": { input: ChatInput0; output: ChatOutput0; event: never };
  "server.generateTitle": { input: ChatInput1; output: ChatOutput1; event: never };
  "server.refreshProviders": { input: ChatInput2; output: ChatOutput2; event: never };
  "server.updateSettings": { input: ChatInput3; output: ChatOutput3; event: never };
  "projects.mutate": { input: ChatInput4; output: ChatOutput4; event: never };
  "orchestration.getThreadProjection": { input: ChatInput5; output: ChatOutput5; event: never };
  "orchestration.dispatchCommand": { input: ChatInput6; output: ChatOutput6; event: never };
  "orchestration.subscribeThread": { input: ChatInput7; output: void; event: ChatEvent7 };
  "orchestration.subscribePromptSuggestion": { input: ChatInput8; output: void; event: ChatEvent8 };
  "orchestration.subscribeShell": { input: ChatInput9; output: void; event: ChatEvent9 };
  subscribeServerConfig: { input: ChatInput10; output: void; event: ChatEvent10 };
  "attachments.createUploadUrl": { input: ChatInput11; output: ChatOutput11; event: never };
  "assets.createUrl": { input: ChatInput12; output: ChatOutput12; event: never };
  "orchestration.getTurnItem": { input: ChatInput13; output: ChatOutput13; event: never };
  "orchestration.subscribeCommandOutput": { input: ChatInput14; output: void; event: ChatEvent14 };
  "server.updateProvider": { input: ChatInput15; output: ChatOutput15; event: never };
  "preview.open": { input: ChatInput16; output: ChatOutput16; event: never };
  "preview.navigate": { input: ChatInput17; output: ChatOutput17; event: never };
  "preview.adjust": { input: ChatInput18; output: ChatOutput18; event: never };
  "preview.refresh": { input: ChatInput19; output: ChatOutput19; event: never };
  "preview.close": { input: ChatInput20; output: ChatOutput20; event: never };
  "preview.list": { input: ChatInput21; output: ChatOutput21; event: never };
  subscribePreviewEvents: { input: ChatInput22; output: void; event: ChatEvent22 };
  "provider.refreshPlugins": { input: ChatInput23; output: ChatOutput23; event: never };
  "orchestration.launchThread": { input: ChatInput24; output: ChatOutput24; event: never };
  "orchestration.sendToThread": { input: ChatInput25; output: ChatOutput25; event: never };
  "server.getUsageSummary": { input: ChatInput26; output: ChatOutput26; event: never };
  "server.refreshUsageRates": { input: ChatInput27; output: ChatOutput27; event: never };
  "provider.consumeResetCredit": { input: ChatInput28; output: ChatOutput28; event: never };
  "terminal.open": { input: ChatInput29; output: ChatOutput29; event: never };
  "terminal.write": { input: ChatInput30; output: ChatOutput30; event: never };
  "terminal.close": { input: ChatInput31; output: ChatOutput31; event: never };
  "terminal.observe": { input: ChatInput32; output: void; event: ChatEvent32 };
  subscribeTerminalMetadata: { input: ChatInput33; output: void; event: ChatEvent33 };
  "terminal.restart": { input: ChatInput34; output: ChatOutput34; event: never };
  "provider.install.start": { input: ChatInput35; output: ChatOutput35; event: never };
  "provider.install.subscribe": { input: ChatInput36; output: void; event: ChatEvent36 };
  "provider.auth.start": { input: ChatInput37; output: ChatOutput37; event: never };
  "provider.auth.complete": { input: ChatInput38; output: ChatOutput38; event: never };
  "provider.auth.cancel": { input: ChatInput39; output: ChatOutput39; event: never };
  "provider.auth.subscribe": { input: ChatInput40; output: void; event: ChatEvent40 };
  "server.getSettings": { input: ChatInput41; output: ChatOutput41; event: never };
  "device.testHost": { input: ChatInput42; output: ChatOutput42; event: never };
  "device.configure": { input: ChatInput43; output: ChatOutput43; event: never };
  "device.list": { input: ChatInput44; output: ChatOutput44; event: never };
  "device.open": { input: ChatInput45; output: ChatOutput45; event: never };
  "device.close": { input: ChatInput46; output: ChatOutput46; event: never };
  subscribeDeviceState: { input: ChatInput47; output: void; event: ChatEvent47 };
  "orchestration.handoffRuns": { input: ChatInput49; output: ChatOutput49; event: never };
  "device.installIosRuntime": { input: { hostId: string }; output: null; event: never };
};
