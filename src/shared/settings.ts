import type { HostAppUpdateState } from "../host-app-update.ts";
import type { ShipmentCloseout } from "../shipment-closeout.ts";
import type { TaskResumption } from "../task-resumption.ts";
import type { TaskIdentity } from "../task-identity.ts";
import type { TaskChange } from "../task-change.ts";
import type { TaskActivityReceipt } from "../task-activity.ts";
import type { TaskStatusOverride } from "../task-status.ts";
import type { PendingInputRecord, PendingAnswerAttempt } from "./pending-input.ts";
import type { ResultPreview } from "./result-preview.ts";
import type { InstalledHapstackBundle, HapstackUpdate } from "./hapstack.ts";
import type { EnvironmentRegistry } from "./environments.ts";
import type { PairedDevice } from "./pairing.ts";
import type { DeveloperBrief, NativeMcpReceipt } from "./worker-mcp.ts";
import type { WorkAreaRecord } from "./work-area.ts";
import type { DurableWake } from "../autonomous-coordination.ts";
import type { WorkerWake } from "./worker-events.ts";
import type { RouteReceipt, ContinuationLink } from "./routing.ts";
import type { CoordinatorCatalog } from "../provider/catalog.ts";
import type { RetainedRequest, RequestReview } from "../chat/requests.ts";
import type { ChatCatalog, SavedChatRequest, ChatCommand, ChatMessage } from "../chat/contracts.ts";
import type {
  Discovery,
  Preferences,
  ProjectBotModel,
  Selection,
  Photo,
  ReleaseEvent,
  PullRequest,
  VisualArtifact,
} from "../../native-viewers/src/lib/api.ts";
import type { T3ToolOutput } from "./t3-contracts.ts";
import type {
  OrderedPlan,
  ReleaseCoverage,
  LifecycleReceipt,
  LifecycleCommandReceipt,
  TaskReviewReceipt,
  ResumeAuthorization,
  BudgetWait,
  BudgetInspection,
  CoordinatorBudget,
  CleanupReceipt,
  WorkerReport,
  ShipmentSettlementRecord,
  TerminalProof,
} from "./task-records.ts";

export interface ConnectionRecord {
  owner?: "tot";
  endpoint: string;
  token: string;
  expiresAt: number;
  credentialId: string;
  environmentId: string;
  version?: string;
  label?: string;
  scope?: string;
}
export type DiscoveryRecord = Discovery & {
  runtimeMode?: string;
  projectsNextCursor?: number | null;
};
export interface SourceLink {
  threadId: string;
  runId: string;
  environmentId?: string;
  itemId?: string;
}
/** One worker result a result turn concerns. */
export interface WorkerControlMember {
  workId: string;
  environmentId: string;
  threadId: string;
  runId: string;
  eventKey?: string;
  reportKey?: string;
}
export interface WorkerRecord {
  targetVersion?: string;
  threadId: string;
  runId?: string | null;
  title?: string;
  status: string;
  projectId?: string;
  projectTitle?: string;
  providerInstanceId?: string;
  driverKind?: string;
  model?: string;
  environmentId?: string;
  sourceEnvironmentId?: string;
  sourceThreadId?: string;
  sourceRunId?: string;
  sourceItemId?: string;
  sourcePosition?: number;
  assignmentWorkId?: string;
  taskId?: string;
  originRunId?: string;
  previousRunId?: string | null;
  startedAt?: string | null;
  requestedAt?: string | null;
  completedAt?: string | null;
  error?: string;
  delegatedFrom?: SourceLink;
  continuationOf?: SourceLink;
  routingReceipt?: string;
  manualSourceItemId?: string;
  acceptedContinuations?: ContinuationLink[];
  continuations?: ContinuationLink[];
  userContinuations?: ContinuationLink[];
  acceptedContinuationObservedAt?: string;
  continuationObservedAt?: string;
  userContinuationObservedAt?: string;
  delegatedTasks?: { taskId: string; threadId?: string; runId?: string; status?: string }[];
  consumedTasks?: string[];
  modelSelection?: {
    instanceId: string;
    model: string | null;
    options?: { id: string; value: string | boolean }[];
  };
}
export interface WorkSource {
  lane?: "background";
  backend: "tot-provider" | "tot-t3" | "legacy-t3";
  sessionId?: string;
  epoch?: string;
  nativeTurnId?: string;
  inputId?: string;
  runId?: string;
  environmentId?: string;
  threadId?: string;
  messageId?: string;
  primaryMessageId?: string;
  assignmentWorkId?: string | null;
}
export interface QueueItem {
  completedAt?: string;
  id: string;
  projectId: string;
  title: string;
  request: string;
  finishCriteria: string;
  dependsOn: string[];
  status: string;
  attempt: number;
  workId: string;
  createdAt: string;
  updatedAt: string;
  kind?: string;
  completion?: string | null;
  evidence?: string;
  error?: string | null;
  blockKind?: string | null;
}
export interface GoalRecord {
  decisions?: string[];
  risks?: string[];
  workId: string;
  projectId: string;
  projectIds?: string[];
  ownerWorkId?: string;
  currentWorkId?: string;
  title: string;
  summary: string;
  done: { text: string; evidence: SourceLink & { itemId: string } }[];
  next: string[];
  revisions: { workId: string; request: string; at: string }[];
  version: number;
  stage?: string;
  createdAt: string;
  updatedAt?: string;
  parts?: {
    reason?: string | null;
    id: string;
    label: string;
    state: string;
    ownerWorkId: string;
    next?: string | null;
    blocker?: string | null;
    evidence?: string | { text: string; evidence: SourceLink & { itemId: string } } | null;
    source?: { workId: string; runId: string; requestId: string };
  }[];
  source?: Record<string, unknown>;
}
export interface InputReceipt {
  restartSources?: { runId: string; messageId: string }[];
  id: string;
  workId: string;
  sessionId: string;
  epoch?: string;
  assignmentWorkId?: string | null;
  backend?: string;
  kind: string;
  phase: string;
  nativeTurnId?: string | null;
  createdAt: string;
  status?: string;
  messageId?: string;
  commandId?: string;
  commandSequence?: number;
  recovery?: "observe-only";
  runId?: string;
  delivery?: string;
  targetRunId?: string;
  nativeClient?: boolean;
  nativeMessageSha256?: string;
  observedAt?: string;
  rejection?: string;
  rejectedAttempt?: InputReceipt;
  command?: ChatCommand;
  projectWorkerResult?: boolean;
  routineScope?: { timeZone: string; scheduledFor: string; projectId?: string };
  promisedSteps?: {
    taskId: string;
    receipt: { then: string; sourceWorkId: string; recordedAt: string };
  }[];
}
export type StoredPhoto = Omit<Photo, "url"> & {
  imageDimensions?: { width: number; height: number };
  path: string;
  uploadedAt: number;
  claimed?: string;
  environmentId?: string;
  credentialId?: string;
  attachmentId?: string;
  sessionId?: string;
  providerSessionId?: string;
  uploadedByDeviceId?: string | null;
};
export type ProviderSelection = {
  profileId: string;
  modelId: string;
  effort?: string;
  serviceTier: string;
  runtimeMode: string;
  selectionHash: string;
  catalogHash?: string;
  evidence?: Record<string, unknown>;
};
export type SessionRecord = {
  id: string;
  backend: string;
  epoch: string;
  state: string;
  environmentId?: string;
  threadId?: string;
  projectId?: string;
  nativeThreadId?: string | null;
  nativeSessionId?: string | null;
  activeInputId?: string | null;
  activeTurnId?: string | null;
  activeRunId?: string | null;
  importedNativeThreadId?: string | null;
  instructionHash?: string;
  instructionVersion?: number;
  createdAt: string;
  updatedAt: string;
  previousEmptyThreadId?: string;
  creationUncertain?: boolean;
  nativeChildGate?: boolean;
  modelMismatch?: boolean;
  effectivePolicy?: Record<string, unknown>;
  workflow?: WorkflowPin;
  readiness?: Record<string, unknown>;
};

export type NativeProviderSession = SessionRecord & {
  backend: "tot-provider";
  selection: ProviderSelection;
};
export type ChatProviderSession = SessionRecord & {
  backend: "tot-t3";
  environmentId: string;
  threadId: string;
  projectId: string;
  selection: Selection;
};
export type ProviderSession = NativeProviderSession | ChatProviderSession;
export interface ProviderConfiguration {
  executable: string;
  executableSha256: string;
  version: string;
  home: string;
  launchArgv: string[];
  customModels: unknown[];
  profileId: string;
  protocol: Record<string, string>;
  source: {
    kind: string;
    providerInstanceId?: string;
    environmentId?: string;
    settingsMode?: string;
    providerVersion?: string | null;
    configuredModelCount?: number;
    requestedModel?: { slug: string; isCustom: boolean; capabilities?: unknown } | null;
    settingsHash?: string;
  };
}

export interface HapstackBundle {
  version: string;
  commit: string;
  entryPath: string;
  source: string;
  root?: string;
  name?: string;
  repository?: string;
  license?: string;
}
export type WorkflowPin = { enabled: false } | { enabled: true; bundle: HapstackBundle };
export interface ChatHandoffRecord {
  epoch: string;
  phase: string;
  createdAt: string;
  commandId: string;
  selectionHash: string;
  workIds: string[];
  from: Partial<RuntimeSource> & { backend: string };
  to: RuntimeSource & {
    sessionId: string;
    coordinatorId: string;
    environmentId: string;
    threadId: string;
    projectId: string;
  };
  sourceAck?: {
    kind?: string;
    acknowledgedAt?: string;
    at?: string;
    workId?: string;
    inputId?: string;
    runId?: string;
    nativeTurnId?: string;
    guidanceHash?: string;
    provenance?: unknown;
    [key: string]: unknown;
  } | null;
  targetAck?: {
    environmentId: string;
    threadId: string;
    importedNativeThreadId: string | null;
    selection: unknown;
    runtimeMode?: string;
    instructionHash: string;
    at: string;
  };
  userRequestedAt?: string;
  acknowledgedAt?: string;
  activatedAt?: string;
  pausedAt?: string;
  pauseId?: string;
  queueResumes?: {
    holdCommandId: string;
    commandId: string;
    state: "pending" | "resumed" | "rejected";
  }[];
  rollback?: string;
  queueHolds?: {
    sessionId: string;
    epoch: string;
    environmentId: string;
    threadId: string;
    commandId: string;
    state: "pending" | "held";
  }[];
  error?: string;
  observedAt?: string;
}

export interface RuntimeRecord {
  version: string;
  executable: string;
  executableSha256: string;
  baseDir: string;
  workspace: string;
  endpoint: string;
  unit: string;
  unitPath: string;
  environmentId?: string;
  phase: string;
  error?: string | null;
  pid?: number;
  observedAt?: string;
}
export interface ChatRuntimeRecord extends RuntimeRecord {
  sourceCommit: string;
  upstreamCommit: string;
  entry: string;
  entrySha256: string;
  distribution: string;
  distributionSha256: string;
  manifestPath: string;
  instructionsFile: string;
  secretFile: string;
  instructionHash: string;
  instructionVersion: number;
  unitSha256: string;
}
export interface ManagedRuntimeRecord extends RuntimeRecord {
  archiveSha256: string;
  environment: Record<string, string>;
  descriptor?: EnvironmentDescriptor;
}
export interface RuntimeSource {
  backend?: string;
  coordinatorId: string;
  environmentId?: string;
  projectId?: string;
  threadId?: string | null;
  sessionId?: string;
  nativeThreadId?: string | null;
}
export interface RuntimeMigration {
  epoch: string;
  phase: string;
  direction: string;
  from: RuntimeSource[];
  to: RuntimeSource;
  workIds: string[];
  error?: string;
  acknowledgedAt?: string;
  activatedAt?: string;
  handoff?: {
    phase: string;
    threadId?: string;
    runId?: string;
    messageId?: string;
    clientRequestId?: string;
  };
}
export interface ProviderHandoffRecord extends RuntimeMigration {
  to: RuntimeSource & { backend: "tot-provider"; sessionId: string };
  acceptedUserCursor?: Record<string, import("node:sqlite").SQLOutputValue> | null;
  readinessHash: string;
  sourceAcks: (RuntimeSource & { workId: string; runId: string; acknowledgedAt: string })[];
  createdAt: string;
  rollbackEpoch?: string;
  targetSetupAck?: {
    sessionId: string;
    nativeThreadId?: string | null;
    instructionHash?: string;
    effectivePolicy?: Record<string, unknown>;
    at: string;
  };
}
export interface ProviderRequestRecord {
  key: string;
  sessionId: string;
  epoch: string;
  workId: string;
  assignmentWorkId?: string | null;
  turnId: string;
  kind: "question" | "permission";
  nativeRequestId: string | number;
  questions:
    | {
        id: string;
        header: string;
        question: string;
        options: { label: string; description: string }[];
        allowCustomAnswer: boolean;
      }[]
    | null;
  summary?: string;
  status: string;
  createdAt: string;
  decisionHash?: string;
  sentAt?: string;
  resolvedAt?: string;
}
export interface RuntimeHandoff extends Omit<RuntimeMigration, "from" | "direction"> {
  direction?: string;
  from: RuntimeSource;
}

/** Settings keys written by Tot, distinct from source T3 execution records. */
export interface Settings {
  [key: `project-evidence:${string}`]: import("../project-evidence.ts").ProjectEvidence;
  "tot-host-links": import("./host-links.ts").TotHostLink[];
  [key: `chat-thread-watches:${string}`]: import("../chat/thread-watches.ts").ThreadWatchState;
  "host-app-update": HostAppUpdateState;
  "chat-update-pause": import("../chat/update-pause.ts").UpdatePause;
  [key: `chat-browser:${string}`]: {
    environmentId: string;
    deviceId: string | null;
    expiresAt: string;
  };
  "chat-result-previews": ResultPreview[];
  [key: `thread-visual:${string}`]: string;
  [key: `artifact:${string}`]: { html: string } | { environmentId: string; attachmentId: string };
  "hapstack-active": InstalledHapstackBundle;
  "hapstack-previous": InstalledHapstackBundle;
  "hapstack-update": HapstackUpdate;
  "paused-agents": (WorkerRecord & {
    runId: string;
    resumable: boolean;
    stoppedByUser: boolean;
    stopMode?: "pause" | "stop";
  })[];
  "agent-run-starts": { key: string; startedAt?: string | null; requestedAt?: string | null }[];
  [key: `resume-run:${string}`]: {
    environmentId?: string;
    credentialId?: string;
    threadId: string;
    runId: string;
    clientRequestId: string;
    accepted?: T3ToolOutput<"t3_thread_send">;
  };
  [key: `worker-follow-up:${string}`]: {
    input: string;
    accepted: T3ToolOutput<"t3_thread_send">;
  };
  [key: `worker-attachment-intake:${string}`]: {
    identity: string;
    threadId: string;
    environmentId: string;
    clientRequestId: string;
  };
  [key: `push-run:${string}`]: {
    status: string;
    done?: boolean;
    verified?: boolean;
    checkedAt?: number;
  };
  "pairing:instanceId": string;
  "pairing:devices": PairedDevice[];
  "private-network": {
    endpoint: string;
    port: number;
    enabled: boolean;
    mode?: "system" | "embedded";
    hostname?: string;
  };
  [key: `chat-card-display:${string}`]: {
    workId: string;
    pullRequests: string[];
    releases: string[];
  };
  [key: `developer-brief:${string}`]: DeveloperBrief;
  [key: `message-task:${string}`]: { taskId: string; goalWorkId: string };
  /** The user's questions tracked with a task until Tot answers them. */
  [key: `task-questions:${string}`]: {
    questions: string[];
    sourceWorkId: string;
    recordedAt: string;
  };
  [key: `task-then:${string}`]: { then: string; sourceWorkId: string; recordedAt: string };
  [key: `request-next:${string}`]: { then: string; sourceWorkId: string; recordedAt: string };
  [key: `task-current:${string}`]: { label: string; threadId: string; recordedAt: string };
  [key: `queued-launch:${string}`]: {
    blockingWorkId: string;
    requestWorkId?: string;
    launch?: Record<string, unknown>;
    inputHash?: string;
    recordedAt: string;
  } | null;
  [key: `native-mcp:${string}`]: NativeMcpReceipt;
  [key: `native-mcp-pending:${string}`]: `native-mcp:${string}`;
  "work-area-actions": WorkAreaRecord[];
  [key: `routine-browser:${string}`]: { sourceWorkId?: string; browserClientId?: string };
  [key: `work-client:${string}`]: {
    clientId: string;
    bootId: string;
    environmentId?: string;
    browserClientId?: string;
    pendingBrowser?: { id: string; deviceId: string };
    nativePreview?: boolean;
  };
  [key: `task-wake:${string}`]: DurableWake;
  [key: `worker-wake:${string}`]: WorkerWake;
  [key: `shipment-settlement:${string}`]: ShipmentSettlementRecord;
  [key: `shipment-settlement-due:${string}`]: { revision: number; pending: boolean };
  [key: `message-final:${string}`]: { eventAt: string };
  [key: `live-response:${string}`]: { text: string; createdAt: string };
  [key: `provider-current-control:${string}`]: string;
  [key: `project-route:${string}`]: RouteReceipt;
  [key: `project-route-owner:${string}`]: `project-route:${string}`;
  [key: `ordered-update:${string}`]: { version: number; recorded: boolean; fingerprint: string };
  [key: `ordered-control:${string}`]: {
    version: number;
    itemId: string;
    revision: number;
    userCursor?: string;
  };
  "ordered-work": OrderedPlan;
  "release-coverages": ReleaseCoverage[];
  "shipment-closeouts": ShipmentCloseout[];
  [key: `task-lifecycle:${string}`]: LifecycleReceipt;
  [key: `task-lifecycle-command:${string}`]: {
    fingerprint: string;
    receipt: LifecycleCommandReceipt;
  };
  [key: `task-review:${string}`]: TaskReviewReceipt;
  [key: `task-resume-authorization:${string}`]: ResumeAuthorization;
  [key: `task-budget-wait:${string}`]: BudgetWait;
  [key: `accepted-runs:${string}`]: WorkerRecord[];
  [key: `proof-attachment:${string}`]: import("../proof-attachments.ts").ProofRecord;
  [key: `push-focus:${string}`]: { focused: boolean; at: number };
  [key: `push-task-seen:${string}`]: boolean;
  "push-muted-kinds": string[];
  "worker-capability-secret": string;
  "worker-gateway-seen": { at: string };
  [key: `worker-capability:${string}`]: import("../worker-capability.ts").WorkerCapability;
  [key: `worker-capability-epoch:${string}`]: number;
  [key: `worker-handoff:${string}`]: import("../worker-handoff.ts").HandoffReceipt;
  [key: `worker-handoff-run:${string}`]: string;
  "task-pr-links": import("../task-pull-requests.ts").TaskPullRequestLink[];
  "unassigned-pull-requests": import("../task-pull-requests.ts").UnassignedPullRequest[];
  [key: `budget-inspection:${string}`]: BudgetInspection;
  [key: `coordinator-budget:${string}`]: CoordinatorBudget;
  [key: `task-resumption:${string}`]: TaskResumption;
  [key: `task-identity:${string}`]: TaskIdentity;
  [key: `task-closed:${string}`]: { taskId: string; recordedAt: string };
  [key: `closed-worker:${string}`]: { taskId: string };
  [key: `worker-dismiss-attempt:${string}`]: { commandId: string; expectedIdleRunIds: string[] };
  [key: `task-change:${string}`]: TaskChange;
  [
    key: `chat-thread-settlement:${string}`
  ]: import("../chat/thread-settlement.ts").ThreadSettlementReceipt;
  [key: `task-user-acceptance:${string}`]: import("../task-acceptance.ts").UserTaskAcceptance;
  [key: `task-dismissal:${string}`]: import("../task-acceptance.ts").UserTaskDismissal;
  [key: `task-activity:${string}`]: TaskActivityReceipt;
  [key: `task-status:${string}`]: TaskStatusOverride;
  [key: `task-title:${string}`]: {
    title: string;
    previous?: unknown;
    receipt: TaskActivityReceipt;
  };
  /** A model-written name for a task whose title only repeated the request; see task-names.ts. */
  [key: `task-name:${string}`]: {
    title: string | null;
    request: string;
    attempts: number;
    triedAt: string;
  };
  [key: `task-cleanup-owner:${string}`]: {
    workId: string;
    releaseIds: string[];
    status: string;
    reason: string;
  };
  [key: `shipment-cleanup:${string}`]: CleanupReceipt;
  [key: `worker-report:${string}`]: WorkerReport;
  [key: `completion-run:${string}`]: { deliveryKey: string; workers: string };
  [key: `conversation-yield:${string}`]: { requestId: string; at?: string };
  [key: `worker-delivery:${string}`]: T3ToolOutput<"t3_thread_send">;
  [key: `completion-intent:${string}`]: {
    deliveryKey: string;
    clientRequestId: string;
    environmentId?: string;
    phase: string;
    workers: (string | null | undefined)[][];
    runId?: string | null;
    itemId?: string;
    outcomeStatus?: string;
    error?: string;
  };
  [key: `release-source:${string}`]: {
    environmentId: string;
    threadId: string;
    runId: string;
    itemId: string;
    verifiedAt: string;
    verification: "github_default_branch_and_package_version";
  };
  [key: `guidance:${string}`]: {
    workId: string;
    credential: string;
    text: string;
    savedAt: string;
    sent?: boolean;
    targetEnvironmentId?: string;
    targetCredential?: string;
    threadId?: string;
    runId?: string;
    error?: string | null;
  };
  [key: `coordinator-context:${string}`]: Record<
    "identity" | "policy" | "projects" | "knowledge" | "unfinished" | "setup",
    string
  >;
  [key: `prompt-context:${string}`]: Record<
    "identity" | "policy" | "projects" | "knowledge" | "unfinished" | "setup",
    string
  >;
  [key: `worker-event:${string}`]: { workId: string; sent: boolean; runId?: string };
  [key: `worker-event-delivery:${string}`]: T3ToolOutput<"t3_thread_send">;
  [key: `worker-control:${string}`]: WorkerControlMember & {
    taskOwned?: boolean;
    sessionId?: string;
    epoch?: string;
    /** Other results told in the same turn. The fields above are the first result's. */
    members?: WorkerControlMember[];
  };
  [key: `assessment-source:${string}`]: {
    workId: string;
    backend?: string;
    source: WorkSource | null;
    at: string;
  };
  "chat-catalog": ChatCatalog;
  "provider-update-check": { checkedAt: string };
  [key: `chat-retained-request:${string}`]: RetainedRequest;
  [key: `chat-request-review:${string}`]: RequestReview;
  [key: `chat-request-control:${string}`]: string;
  [key: `chat-request-focus:${string}`]: { workId: string; revision: number };
  [key: `chat-run:${string}`]: {
    id: string;
    userMessageId: string;
    status: string;
    ordinal?: number;
    queueHeld?: boolean | null;
    steerWhenReady?: import("../chat/contracts.ts").ChatRun["steerWhenReady"];
    promotedToRunId?: string;
    delegatedCompletion?: import("../chat/contracts.ts").ChatRun["delegatedCompletion"];
  };
  /** Fingerprint of the last dispatched unfinished-request check in one conversation epoch. */
  [key: `chat-request-review-basis:${string}`]: string;
  /** The latest browser attempt in one coordinator run: its time and any exact error. */
  [key: `browser-check:${string}`]: { at: string; operation: string; error: string | null };
  [key: `chat-native-completion:${string}`]: {
    sourceWorkId: string;
    parentRunId: string;
    generation: number;
    taskIds: string[];
  };
  [key: `chat-message-work:${string}`]: string;
  [key: `chat-selected-project:${string}`]: string;
  [key: `chat-message-input:${string}`]: string;
  [key: `chat-draft-context:${string}`]: NonNullable<ChatMessage["context"]>;
  [key: `persona-read:${string}:${string}`]: string;
  [key: `project-last-reply:${string}`]: { id: string; at: string };
  [key: `project-bot-model:${string}`]: { selection: ProjectBotModel | null };
  [key: `chat-intake:${string}`]: {
    delivery: "steer" | "start" | "pending";
    afterWorkId?: string;
    observedRunId?: string;
    createdAt: string;
  };
  [key: `chat-request:${string}`]: SavedChatRequest;
  [key: `chat-decision:${string}`]: { phase: string; requestId: string; sessionId: string };
  [key: `artifacts:${string}`]: (VisualArtifact & { threadId?: string; createdAt?: string })[];
  [key: `message-worker-details:${string}`]: import("./project-worker-details.ts").ProjectWorkerDetail[];
  [key: `message-artifacts:${string}`]: string[];
  [key: `chat-upload:${string}`]: {
    attachmentId: string;
    relativeUrl: string;
    expiresAt: number | "Infinity" | "-Infinity" | "NaN";
    phase: string;
  };
  [key: `worker-stream-cursor:${string}`]: number;
  "worker-stream-auth": {
    environmentId: string;
    endpoint: string;
    accessToken: string;
    expiresAt: number;
    grantId: string;
  };
  "worker-stream-state": { phase: string; observedAt?: string; reason?: string; threadId?: string };
  [key: `worker-stream-auth:env-${string}`]: Settings["worker-stream-auth"];
  [key: `worker-stream-state:env-${string}`]: Settings["worker-stream-state"];
  "hapstack-effective": HapstackBundle;
  [key: `work-hapstack:${string}`]: HapstackBundle;
  [key: `work-hapstack-state:${string}`]: WorkflowPin;
  [key: `project-worker-workflow-supplied:${string}`]: {
    environmentId: string;
    threadId: string;
    version: string;
    suppliedAt: string;
  };
  "chat-handoff": ChatHandoffRecord;
  "managed-runtime": ManagedRuntimeRecord;
  "chat-t3-runtime": ChatRuntimeRecord;
  "chat-background-session": string;
  [key: `chat-background-result:${string}`]: {
    text: string;
    messageId: string;
    parentSessionId: string;
    parentEpoch: string;
    delivered?: boolean;
  };
  "chat-provider-source": {
    environmentId: string;
    checkedAt: string;
    local: boolean;
    /** Legacy; Tot Chat provider settings are no longer imported from T3 Code. */
    unavailable: string[];
    credentialsDirectory: string | null;
  };
  "chat-t3-auth": {
    environmentId: string;
    endpoint: string;
    accessToken: string;
    expiresAt: number;
    grantId: string;
    scopes: string[];
  };
  "tot-project-connection": ConnectionRecord;
  "tot-native-project-dispatch": { environmentId: string };
  "tot-project-pending-auth": PendingAuth;
  "tot-project-import-source": { environmentId: string; projects: DiscoveryRecord["projects"] };
  "tot-project-import-connection": ConnectionRecord;
  "tot-project-import-pending-auth": PendingAuth;
  /** Deleted Tot project ids. A creation id is never reused, since the backend replays its receipt. */
  "tot-project-tombstones": string[];
  "tot-project-import-completed": {
    imported: string[];
    unavailable: { title: string; reason: string }[];
    /** Absent on imports recorded before Tot kept import details. */
    at?: number;
    endpoint?: string | null;
  };
  "runtime-migration": RuntimeMigration;
  [key: `runtime-handoff:${string}`]: RuntimeHandoff;
  pendingAuth: PendingAuth;
  "pendingAuth:managed": PendingAuth;
  connection: ConnectionRecord;
  "connection:managed": ConnectionRecord;
  discovery: DiscoveryRecord;
  "discovery:managed": DiscoveryRecord;
  "environment-registry": EnvironmentRegistry;
  [key: `pendingAuth:env-${string}`]: PendingAuth;
  [key: `connection:env-${string}`]: ConnectionRecord;
  [key: `discovery:env-${string}`]: DiscoveryRecord;
  preferences: Partial<Preferences>;
  /** The chat thread's predicted next message; unpersisted by the backend, replaced on each turn. */
  "chat-prompt-suggestion": { threadId: string; runId: string; text: string } | null;
  /** Custom CSS for Tot's own interface; see src/ui-theme.ts. */
  "ui-theme": { css: string; updatedAt: string; previous: string | null };
  /** Earlier custom instruction texts, newest first. */
  "instruction-history": { text: string; replacedAt: string }[];
  selection: Selection & { projectId?: string; projectTitle?: string };
  "selection:managed": Selection & { projectId?: string; projectTitle?: string };
  "chat-selection": Selection;
  "provider-selection": ProviderSelection;
  "provider-config": ProviderConfiguration;
  "provider-handoff": ProviderHandoffRecord;
  "provider-catalog": CoordinatorCatalog;
  "coordinator-backend": "tot-t3" | "tot-provider" | "legacy-t3" | "paused";
  "runtime-coordinator-role": "worker" | "managed";
  queue: QueueItem[];
  "release-events": ReleaseEvent[];
  "pull-request-cards": (PullRequest & {
    linkedThreadId?: string;
    linkedEnvironmentId?: string;
    associations?: {
      workId: string;
      threadId: string;
      environmentId?: string;
      projectId?: string;
    }[];
  })[];
  [key: `message-report:${string}`]: NonNullable<
    import("./task-records.ts").WorkerReport["context"]
  > & {
    reportKey: string;
    kind?: string;
    status?: string;
    terminal?: { itemId: string; textHash: string; length: number; truncated: boolean };
  };
  "pending-input-records": PendingInputRecord[];
  [key: `pending-input-attempt:${string}`]: PendingAnswerAttempt;
  "chat-current-session": string;
  "provider-current-session": string;
  "chat-native-client-since": string;
  "chat-access-ceiling": string;
  [key: `work-environment:${string}`]: string;
  [key: `work-worker-environment:${string}`]: string;
  [key: `worker-activity-cursor:${string}`]: { coordinatorRunId: string; position: number };
  [key: `coordinator-environment:${string}`]: string;
  [key: `work-goal:${string}`]: string;
  [key: `work-goal-correction:${string}`]: string;
  [key: `deployment-activity:${string}`]: {
    projectId: string;
    project: string;
    environment: string;
    commit: string;
    failed: boolean;
    count: number;
  };
  [key: `work-kind:${string}`]: string;
  [key: `work-activity-provider-session:${string}`]: string;
  [key: `workers:${string}`]: WorkerRecord[];
  [key: `work-source:${string}`]: WorkSource;
  [key: `stop:${string}`]: { requestedAt: string; completed?: boolean; runId?: string };
  [key: `stopped-run:${string}`]:
    | {
        requestedAt?: string;
        observedAt?: string;
        reason?: string;
        threadId?: string;
        stopMode?: "pause" | "stop";
        pausedQueueRunIds?: string[];
        retiredEnvironmentId?: string;
        pauseOriginId?: string;
        effortChangeId?: string;
      }
    | boolean;
  [key: `release-required:${string}`]: boolean;
  [key: `runtime-retired:${string}`]: boolean | { epoch: string; acknowledgedAt?: string };
  [key: `coordinator-archived:${string}`]: boolean;
  [key: `goal:${string}`]: GoalRecord;
  [key: `request-progress:${string}`]: GoalRecord;
  [key: `provider-input:${string}`]: InputReceipt;
  [key: `provider-request:${string}`]: ProviderRequestRecord;
  [key: `provider-guidance:${string}`]: {
    workId: string;
    text: string;
    phase: string;
    turnId: string;
  };
  [key: `provider-phase:${string}`]: string;
  [key: `provider-text:${string}`]: string;
  [key: `provider-outcome:${string}`]: {
    status: string;
    evidence: string;
    runtimeAssessment?: number;
    workersBasis?: string;
    completion?: string | null;
    review?: { kind: string; needs: string; recommendation?: string } | null;
    source?: WorkSource | null;
    assessedAt?: string;
    results?: TerminalProof[];
  };
  [key: `chat-session:${string}`]: ChatProviderSession;
  [key: `provider-session:${string}`]: NativeProviderSession;
  [key: `assessment-scope:${string}`]: string[];
  [key: `work-runs:${string}`]: string[];
  [key: `work-position:${string}`]: number;
  [key: `thread-position:${string}`]: number;
  [key: `work-report-position:${string}`]: number;
  [key: `chat-cursor:${string}`]: number;
  [key: `chat-automation:${string}`]: { at: string; paused: boolean };
  [key: `chat-pending-selection:${string}`]: { selection: Selection; commandId: string };
  [key: `message-photos:${string}`]: string[];
  [key: `message-thread-images:${string}`]: {
    threadId: string;
    environmentId: string;
    images: Pick<Photo, "id" | "name" | "mimeType" | "sizeBytes">[];
    attachments?: (Pick<Photo, "id" | "name" | "mimeType" | "sizeBytes"> & { type: "image" | "file" })[];
  };
  [key: `photo:${string}`]: StoredPhoto;
  [key: `task-target:${string}`]: {
    projectId: string;
    version: string;
    sourceWorkId: string;
    selection?: string;
    policyEvidence?: string;
  };
  [key: `run-state:${string}`]: {
    runId: string;
    status: string;
    purpose?: "request" | "report";
    observedAt: string;
    /** When T3 recorded the run as finished, on its own clock. */
    completedAt?: string | null;
    backend?: string;
    routineModelKey?: string | null;
  };
  /** The last value of a fact the user forgot, so older messages cannot quietly teach it back. */
  [key: `memory-forgotten:${string}`]: string | null;
  /** A final reply whose <tot-facts> block was already applied to memory. */
  [key: `memory-applied:${string}`]: boolean;
  [key: `message-source:${string}`]: {
    threadId?: string;
    environmentId?: string;
    itemId: string;
    backend?: string;
    sessionId?: string;
    phase?: string | null;
    runId?: string;
    position?: number;
    streaming?: boolean;
  };
  [key: `send-intent:${string}`]: {
    phase: string;
    threadId: string;
    runId?: string;
    messageId?: string;
    delivery?: string;
    reason?: string | null;
    requestedAt?: string;
    acceptedAt?: string;
  };
}
export type T3Project = T3ToolOutput<"t3_project_list">["projects"][number];
export type T3Thread = T3ToolOutput<"t3_thread_read">["thread"];
export type T3Item = T3ToolOutput<"t3_thread_read">["items"][number];
export type T3Run = T3ToolOutput<"t3_thread_read">["recentRuns"][number];

export interface EnvironmentDescriptor {
  environmentId: string;
  orchestrationProtocolVersion: number;
  serverVersion: string;
  label: string;
}
export interface OAuthMetadata {
  issuer: string;
  registration_endpoint: string;
  authorization_endpoint: string;
  token_endpoint: string;
}
export interface PendingAuth {
  endpoint: string;
  descriptor: EnvironmentDescriptor;
  metadata: OAuthMetadata;
  clientId: string;
  redirectUri: string;
  verifier: string;
  state: string;
  createdAt: number;
}
