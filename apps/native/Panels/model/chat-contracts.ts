// Wire types used by the native thread and usage panels. Based on Tot's
// October 18 RPC contracts (MIT, vendor/t3/LICENSE). No server dependencies.
import type { JsonValue } from "../../../../src/shared/json.ts";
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
type ChatRecord31 = {
  [key: string]: unknown;
  provider?: unknown | null;
  instanceId?: unknown | null;
  model: unknown;
  options?: unknown | null;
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
  providers: Array<ChatRecord25 | null>;
  usageLimitSources?: Array<ChatRecord46 | null> | null;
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
type ChatOutput5_Objects_ = ChatRecord67;
type ChatOutput5 = ChatRecord176 & { projectBotAssignmentThroughRunId?: string };
type ChatEvent7_Objects_ = ChatRecord234;
type ChatEvent7 =
  | { [key: string]: unknown; kind: "changed"; sequence: number }
  | { [key: string]: unknown; kind: "synchronized" }
  | ChatRecord245
  | ChatRecord271
  | ChatRecord272;
type ChatInput28 =
  | { [key: string]: unknown; instanceId: string }
  | { [key: string]: unknown; sourceId: string; accountId: string; creditId: string };
export type ChatProjection = ChatOutput5;
export type ChatThreadEvent = ChatEvent7;
export type ChatRun = ChatProjection["runs"][number];
export type LimitConfig = ChatRecord47;
export type ResetCreditInput = ChatInput28;
