import {
  defaultAppearance,
  defaultColor,
  type Appearance,
  type CompanionChoices,
  type CompanionColor,
} from "../../../src/shared/companion.ts";
import { apiFetch } from "./machines.ts";

export type ModelOptionChoice = {
  id: string;
  label: string;
  isDefault?: boolean | null;
  description?: string | null;
};
export type ModelOption =
  | {
      id: string;
      label: string;
      type: "select";
      options: ModelOptionChoice[];
      currentValue?: string | null;
      description?: string | null;
      promptInjectedValues?: string[] | null;
    }
  | {
      id: string;
      label: string;
      type: "boolean";
      currentValue?: boolean | null;
      description?: string | null;
    };
export type ModelOptionValues = Record<string, string | boolean>;
export type Model = { id: string; label?: string | null; options?: ModelOption[] };
export type Provider = {
  providerInstanceId: string;
  driverKind: string;
  displayName?: string | null;
  models: Model[];
  canRunChildTask: boolean;
  /** T3 runtime modes this provider supports, when reported. */
  runtimeModes?: string[];
  constraints?: string[];
};
export type Project = {
  id: string;
  title: string;
  environmentId?: string;
  location?: "local" | "remote";
  remoteWorkspaceRoot?: string;
  workspaceRoot?: string;
  faviconPath?: string | null;
  faviconVersion?: string | null;
};
export type Discovery = {
  environmentId?: string;
  projectEnvironmentId?: string | null;
  providers: Provider[];
  projects: Project[];
  checkedAt?: string;
  projectsNextCursor?: unknown;
  /** The most permissive runtime mode the T3 connection authorized. */
  runtimeMode?: string;
};
export type Selection = {
  environmentId?: string;
  providerId: string;
  providerTitle: string;
  modelId: string;
  modelTitle: string;
  options?: ModelOptionValues;
  /** Resolved runtime mode for new requests; inherits the connection's ceiling unless chosen. */
  runtimeMode?: string;
  scope?: "workspace";
};
export type ProjectBotModel = Pick<Selection, "providerId" | "modelId"> & {
  options?: Record<string, string>;
};
export type { Appearance, CompanionColor } from "../../../src/shared/companion.ts";
export type Theme = "system" | "light" | "dark";
export type { AppThemeId } from "../../../src/shared/app-themes.ts";
export type Preferences = {
  hapstack: boolean;
  appearance: Appearance;
  color: CompanionColor;
  nickname: string;
  motion: boolean;
  theme: Theme;
  /** Colour themes for each appearance; the light, dark or system choice above picks which shows. */
  lightPalette: import("../../../src/shared/app-themes.ts").AppThemeId;
  darkPalette: import("../../../src/shared/app-themes.ts").AppThemeId;
  /** One theme for both appearances, saved by earlier builds. Read only; see resolveThemePair. */
  palette?: import("../../../src/shared/app-themes.ts").AppThemeId;
  /** Standing guidance from the user that supplements Tot's built-in role. */
  customInstructions: string;
  detailedReplies: boolean;
  progressUpdates: boolean;
  /** Offer the predicted next message in an empty composer after Tot replies. */
  promptSuggestions: boolean;
  favoriteModels: { providerId: string; modelId: string }[];
  projectBotModel?: ProjectBotModel | null;
  workerModel?: Pick<Selection, "providerId" | "modelId" | "options"> | null;
  /** Shared custom style from the host. */
  themeCss?: string;
  themeCssCanUndo?: boolean;
};
export type VisualArtifact = {
  id: string;
  itemId?: string;
  attachmentId?: string;
  runId?: string | null;
  position?: number;
  title: string;
  height: number;
  heights?: [number, number][];
};
export type ReplyScope =
  | { kind: "message"; messageId: string }
  | { kind: "group"; messageId: string; workId: string };
export type ChatMessage = {
  delivery?: {
    phase: "sending" | "accepted" | "unconfirmed";
    delivery?: string;
    reason?: string | null;
    error?: string;
  } | null;
  localDelivery?: "sending" | "unconfirmed" | "accepted";
  localError?: string;
  localRequestId?: string;
  run_id?: string | null;
  artifacts?: VisualArtifact[];
  id: string;
  project_id?: string | null;
  role: "user" | "assistant";
  text: string;
  work_id?: string | null;
  created_at: string;
  streaming?: boolean;
  photos?: Photo[];
  /** Set once, when this message became its work's actual terminal response. */
  response_event_at?: string | null;
  /** The exact message the user replied to, when they used Reply. */
  reply_to_message_id?: string | null;
  reply_to?: ReplyScope | null;
};
export type Photo = {
  id: string;
  type?: "image" | "file";
  name: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
};
export type Worker = {
  environmentId?: string;
  threadId: string;
  title: string;
  status: string;
  providerInstanceId?: string;
  driverKind?: string;
  model?: string;
  projectId?: string;
  projectTitle?: string;
  startedAt?: string | null;
  completedAt?: string | null;
  runId?: string | null;
};
export type Agent = {
  completedAt?: string | null;
  environmentId?: string | null;
  targetVersion?: string | null;
  resumable?: boolean;
  stopMode?: "pause" | "stop";
  /** T3's thread role (for example 'research'), only when T3 reports one. */
  role?: string | null;
  threadId: string;
  title: string;
  projectId: string | null;
  projectTitle: string | null;
  providerInstanceId: string | null;
  driverKind: string | null;
  model: string | null;
  /** The worker's reasoning effort; `effort: null` when the model supports one but none was recorded. Absent when not applicable. */
  reasoning?: { effort: string | null; label: string };
  status: string;
  updatedAt: string | null;
  /** When the current run actually started in T3; null when T3 has not reported it. */
  startedAt: string | null;
  requestedAt: string | null;
  runId: string | null;
  parentThreadId: string | null;
  ownedByTot: boolean;
  /** A verified pending question for this agent, when the service reports it. Absent on older services. */
  attention?: "question" | "approval" | null;
};
export type ThreadItem = {
  itemId?: string;
  position?: number;
  type?: string;
  title?: string | null;
  text?: string | null;
  projectActivityOnly?: true;
  status?: string | null;
  createdBy?: string | null;
  creationSource?: string | null;
  senderThreadId?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  runId?: string | null;
  /** Present when the text was cut at the backend limit; fetch the rest from this offset. */
  nextTextOffset?: number | null;
};
export type AgentThreadResponse = {
  historyBefore?: number | null;
  artifacts?: VisualArtifact[];
  thread: { id?: string; title?: string; status?: string; [key: string]: unknown };
  items: ThreadItem[];
  nextPosition: number | null;
  hasMore: boolean;
  recentRuns?: {
    runId?: string;
    status?: string;
    providerInstanceId?: string | null;
    model?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
  }[];
};
export type { RoutineSchedule, RoutineProjectTarget } from "../../../src/routines.ts";
export type Routine = Omit<
  import("../../../src/routines.ts").Routine,
  "sourceWorkId" | "deletedAt"
>;
export type RoutinesResponse = ReturnType<
  import("../../../src/routines.ts").RoutineScheduler["view"]
>;
/** The Hapstack bundle Tot pins for new requests, and its automatic update check. */
export type HapstackItem = { name: string; title: string; description: string };
export type HapstackInfo = {
  /** What the active bundle's files contain; absent from hosts that predate it. */
  contents?: { skills: HapstackItem[]; playbooks: HapstackItem[]; principles: HapstackItem[] };
  usage?: {
    workerCount: number;
    lastSuppliedAt: string | null;
    lastVersion: string | null;
  };
  name?: string;
  version?: string;
  commit?: string;
  repository?: string;
  license?: string;
  source?: "bundled" | "app-managed";
  update?: {
    automatic: boolean;
    status: "unchecked" | "checking" | "up_to_date" | "check_failed" | "incompatible";
    lastChecked?: string;
    availableVersion?: string;
    availableCommit?: string;
    error?: string | null;
    checkIntervalMs: number;
  };
};
export type RecentProjectActivity = {
  environmentId: string | null;
  latestByProject: Record<string, string>;
};
export type AgentsResponse = {
  checkedAt: string;
  projectActivity?: RecentProjectActivity;
  agents: Agent[];
  paused?: Agent[];
  errors: { projectId: string; message: string }[];
};
export type Activity = {
  type?: string;
  status?: string | null;
  title: string;
  text?: string;
  itemId?: string;
  createdAt?: string;
};
export type GoalProgress = {
  workId: string;
  projectId: string;
  title: string;
  summary: string;
  stage: string;
  version: number;
  currentWorkId: string;
  canRefine: boolean;
  parts?: {
    id: string;
    label: string;
    state: string;
    ownerWorkId: string;
    next?: string;
    blocker?: string;
  }[];
  done: { text: string; evidence: { threadId: string; runId: string; itemId: string } }[];
  next: string[];
  revisions: { workId: string; request: string; at: string }[];
  completionEvidence: { workId: string; evidence: string }[];
};
export type Work = {
  kind?: "chat" | "assignment";
  source?: { backend: "legacy-t3" | "tot-provider" | "tot-t3" } | null;
  goal?: GoalProgress | null;
  goalWorkId?: string | null;
  execution?: import("../../../src/work-execution").WorkExecution;
  id: string;
  project_id?: string | null;
  request: string;
  status: string;
  thread_id?: string | null;
  run_id?: string | null;
  result?: string | null;
  error?: string | null;
  activity: Activity[];
  threadActivity?: Activity[];
  /** Worker threads T3 reports for this work; never the coordinator thread. */
  workers?: Worker[];
  outcome?: {
    status: string;
    completion?: string;
    evidence?: string;
    dependsOn?: string[];
    blockKind?: string;
  } | null;
  usage?: { availability: "unavailable"; reason: string };
  created_at: string;
  updated_at: string;
};
export type Knowledge = { project_id: string; text: string; updated_at: string };
export type Connection = {
  owner?: "tot";
  endpoint: string;
  environmentId?: string;
  label?: string;
  version?: string;
  expiresAt: number;
  scope?: string;
} | null;
export type LocalExecutable = { name: string; installed: boolean };
export type ReleaseEvent = {
  id: string;
  workId: string;
  projectId: string;
  projectTitle: string;
  version: string;
  status: "shipped";
  shippedAt: string;
  summary: string;
  changes: string[];
  checks: string[];
  repositoryUrl: string;
  commit: string;
  commitUrl: string;
  /** When the service checked the default branch and package version on GitHub. */
  verifiedAt?: string;
  verification?: "github_default_branch_and_package_version";
};
export type TotState = {
  browserSignIns?: import("../../../src/chat/browser-sign-in.ts").BrowserSignInCard[];
  /** Changes after a persona is saved, edited or deleted on the host. */
  personasRevision?: string | null;
  /** Recent routine executions and the exact chat messages each produced. */
  routineRuns?: import("../../../src/routine-timeline.ts").RoutineTimelineRun[];
  harnessPending?: boolean;
  instanceId?: string;
  /** The service revision this snapshot was taken at (epoch-based, so a restart never reuses one). */
  rev?: number;
  revision?: number;
  /** Whether older messages exist before the returned window, and the opaque cursor to read them. */
  history?: { hasOlder: boolean; cursor: string | null };
  agents?: AgentsResponse;
  /** The running Tot service, from its own package manifest at startup. */
  service?: { version: string; sourceCommit?: string | null; sourceDigest?: string };
  projectExecution?: "tot";
  coordinator?: CoordinatorStatus | null;
  runtime?: {
    environments?: import("../../../src/shared/environments.ts").EnvironmentsView;
    coordinatorRole: "worker" | "managed" | "tot-chat";
    worker: Connection;
    coordinator: Connection;
    managed: Connection;
    runtime: {
      version: string;
      environmentId?: string;
      endpoint: string;
      unit: string;
      phase: string;
      error?: string;
    } | null;
    managedCatalog: Discovery | null;
    managedSelection: Selection | null;
    migration: {
      epoch: string;
      phase: string;
      direction: string;
      error?: string;
      activatedAt?: string;
    } | null;
  };
  releases?: ReleaseEvent[];
  /** Tot's todo-style view of user-requested T3 work, derived by the service from durable records. */
  pendingInputs?: PendingInput[];
  pullRequests?: PullRequest[];
  connection: Connection;
  discovery: Discovery | null;
  selection: Selection | null;
  preferences: Partial<Preferences>;
  /** The companion choices this host accepts. Absent on hosts older than the capability. */
  companionChoices?: CompanionChoices;
  messages: ChatMessage[];
  work: Work[];
  knowledge: Knowledge[];
  local?: LocalExecutable[];
  hapstack?: HapstackInfo;
  t3PublicEndpoint: string | null;
  connectionError: string | null;
  dataDir?: string;
};
export type WorkSummaryState =
  | "needs-input"
  | "working"
  | "checking"
  | "queued"
  | "ready-to-test"
  | "blocked"
  | "failed"
  | "partial"
  | "held"
  | "done"
  | "shipped"
  | "budget-wait";
export type TaskProvider = { instanceId: string; driverKind: string | null; name: string };
export type TaskThread = {
  threadId: string;
  environmentId?: string;
  projectId?: string;
  link: string;
  title: string;
  status: string;
  provider: TaskProvider | null;
  model: string | null;
};
export type TaskPullRequest = {
  id: string;
  url: string;
  repository: string;
  number: number;
  title: string;
  state: string | null;
  isDraft: boolean;
  checks: { total: number; passed: number; failed: number; pending: number } | null;
  headCommit?: string | null;
  mergeCommit?: string | null;
  checkedAt?: string | null;
  live: boolean;
  review?: string | null;
  mergeState?: string | null;
};
export type WorkSummaryItem = {
  issue?: {
    state: "open" | "closed";
    commentCount: number;
    lastComment?: string;
    labels: string[];
    assignees: string[];
  };
  id: string;
  title: string;
  project: string;
  projectId: string | null;
  state: WorkSummaryState;
  label: string;
  /** An explicit user choice of task status, independent of execution and verification. */
  statusOverride?: { reason: string; recordedAt: string };
  observedStatus?: {
    state: WorkSummaryState;
    label: string;
    reason: string | null;
    next: string | null;
  };
  /** Why it is blocked, failed or held, in plain words. */
  reason: string | null;
  next: string | null;
  progress: string | null;
  asked: string;
  /** While working: the latest request on this task, when it is not the task's own title. */
  current?: string | null;
  updatedAt: string;
  threadId: string | null;
  workIds: string[];
  /** Tot chat runs whose replies are about this task. */
  chatRuns?: string[];
  /** Exact saved result messages, including worker facts with no coordinator run. */
  chatMessages?: string[];
  /** Tot's delivered explanation of an exact worker result, without handoff packaging. */
  resultSummaries?: { messageId: string; summary: string }[];
  followUps: number;
  threads: TaskThread[];
  pullRequests: TaskPullRequest[];
  shipments: { version: string | null; shippedAt: string | null; commitUrl: string | null }[];
  isWorking?: boolean;
  blocked?: boolean;
  finishedAt?: string | null;
  userAcceptedAt?: string | null;
  /** The user cleared this task from the Tasks bar. Nothing was completed or stopped. */
  dismissedAt?: string | null;
  nextWake?: { at: string; timeZone: string; reason: string; status: string } | null;
  activity?: string | null;
  result?: string | null;
  /** Older hosts return cleanup reasons as plain strings. */
  remaining: ({ title: string; gate: string } | string)[];
  /** The verified result's open review: a device check, decision or user test. */
  review?: { kind: string; needs: string; recommendation?: string } | null;
  reviewEvidence?: ReturnType<typeof import("../../../src/task-review.ts").taskReviewEvidence>;
};
/** The task the user picked for their next message. Exact ids travel hidden; only the title is shown. */
export type TaskReference = {
  taskId: string;
  workIds: string[];
  projectId: string | null;
  project: string;
  title: string;
  threadIds: string[];
};
export type CoordinatorStatus = {
  nativeClient?: boolean;
  /** The backend's predicted next message for the chat thread, after its latest completed run. */
  promptSuggestion?: { threadId: string; runId: string; text: string } | null;
  resultCardDisplays?: { workId: string; pullRequests: string[]; releases: string[] }[];
  resultPreviews?: { id: string; displayWorkId: string; workId?: string; title: string }[];
  /** Each visible worker result message and the exact thread run that produced it. */
  workerResults?: { messageId: string; environmentId: string; threadId: string; runId: string }[];
  worktreeCleanups?: {
    id: string;
    messageId: string;
    title: string;
    status: "pending" | "removed" | "kept";
    reason?: string;
  }[];
  backend: "legacy-t3" | "tot-provider" | "tot-t3" | "paused";
  providerAccess?: {
    instanceId: string;
    name: string;
    enabled: boolean;
    installed: boolean;
    version: string | null;
    status: string;
    auth: string;
  }[];
  composerCatalog?: Discovery | null;
  runtime?: {
    environmentId: string;
    endpoint: string;
    authorized: boolean;
    streaming: boolean;
  } | null;
  error?: string | null;
  requestedLegacySelection?: Selection | null;
  config: { version: string; profileId: string } | null;
  requestedOptions?: { effort?: string; serviceTier?: string };
  catalog: {
    hostSetupNotice?: string | null;
    profileId: string;
    authenticated: boolean;
    models: {
      id: string;
      model: string;
      label?: string;
      isCustom?: boolean;
      supportedReasoningEfforts: { reasoningEffort: string }[];
      serviceTiers: { id: string; name?: string }[];
    }[];
  } | null;
  selection: {
    profileId: string;
    providerId?: string;
    modelId: string;
    effort: string;
    serviceTier: string;
    options?: ModelOptionValues;
    runtimeMode: string;
  } | null;
  session: {
    id: string;
    epoch: string;
    state: string;
    activeWorkId?: string | null;
    activeRunId?: string | null;
    instructionHash: string;
    nativeThreadId?: string | null;
    threadId?: string;
    environmentId?: string;
  } | null;
  workerStream: { authenticated: boolean; state: { phase: string; reason?: string } };
  handoff: { epoch: string; phase: string; rollbackEpoch?: string } | null;
  pending: {
    key: string;
    kind: "permission" | "question";
    status: "pending" | "responding";
    live: boolean;
    summary?: string;
    questions?: { id: string; question: string }[];
  }[];
};
export type InputQuestion = {
  id: string;
  header: string;
  question: string;
  options: { label: string; description?: string | null; value?: string | null }[];
  multiSelect?: boolean | null;
  allowCustomAnswer?: boolean | null;
  initialAnswer?: string | null;
  required?: boolean | null;
};
export type PendingInput = {
  key: string;
  environmentId: string;
  threadId: string;
  requestId: string | null;
  title: string;
  projectTitle?: string;
  questions: InputQuestion[];
  schemaHash?: string;
  status: "pending" | "unverified";
  responding?: boolean;
  error?: string | null;
  firstSeenAt: string;
};
export type PullRequest = {
  id: string;
  workId: string;
  host: string;
  repository: string;
  number: number;
  url: string;
  title?: string | null;
  state?: string | null;
  isDraft?: boolean | null;
  headBranch?: string | null;
  baseBranch?: string | null;
  headCommit?: string | null;
  mergeCommit?: string | null;
  checkedAt: string;
  source: "github_live" | "t3_snapshot";
  checks?: { total: number; passed: number; failed: number; pending: number } | null;
  review?: string | null;
  mergeState?: string | null;
  error?: string;
};
export const terminalStatuses = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
  "blocked",
]);

export const defaultPreferences: Preferences = {
  hapstack: true,
  appearance: defaultAppearance,
  color: defaultColor,
  nickname: "Tot",
  motion: true,
  theme: "system",
  lightPalette: "tot-bot",
  darkPalette: "tot-bot",
  customInstructions: "",
  detailedReplies: false,
  progressUpdates: true,
  promptSuggestions: true,
  favoriteModels: [],
};

/** A failed request. `status` lets callers tell a missing route (404) or an expired cursor (410) from a real failure. */
export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, {
    ...init,
    headers: { accept: "application/json", ...init?.headers },
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new ApiError(data.error ?? "The request failed.", response.status);
  }
  const data = await response.json().catch(() => ({}));
  return data as T;
}

export async function post<T = { ok: true }>(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await apiFetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-tot-request": "1" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error ?? "The request failed.");
  }
  const data = await response.json().catch(() => ({}));
  return data as T;
}

export function safeHref(url: string | undefined | null) {
  if (!url) return undefined;
  return /^https?:\/\//i.test(url) || url.startsWith("t3-thread://v1/") ? url : undefined;
}

export function providerName(provider: Provider) {
  return provider.displayName || provider.driverKind;
}

export function isConnected(state: Pick<TotState, "connection">) {
  return Boolean(state.connection && state.connection.expiresAt > Date.now());
}

export function relativeTime(value: string, now = Date.now()) {
  const seconds = Math.max(0, (now - Date.parse(value)) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  const date = new Date(value);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  return sameDay
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}

export type TotChatSetup = {
  chat: CoordinatorStatus;
  migration: {
    epoch: string;
    phase: string;
    pauseId?: string;
    error?: string;
    userRequestedAt?: string;
    sourceAck?: unknown;
  } | null;
};
