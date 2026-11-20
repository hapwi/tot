import type { TerminalReport, TerminalScan, WorkerEvent } from "./worker-events.ts";
import type { WorkSource, WorkerRecord } from "./settings.ts";
import type { DurableWake } from "../autonomous-coordination.ts";

export interface OrderedItem {
  id: string;
  title: string;
  request: string;
  finishCriteria: string;
  gate: "continue" | "check" | "stopped" | "deferred" | "cancelled";
  completion: "outcome" | "shipment";
  workId: string | null;
  projectIds?: string[];
  revision: number;
  delivery: { inputId: string; controlWorkId: string; phase: string; error?: string } | null;
}
export interface OrderedPlan {
  version: number;
  items: OrderedItem[];
  source?: Partial<WorkSource> & { workId: string; evidence: string };
  updatedAt?: string;
}
export interface ReleaseCoverage {
  releaseId: string;
  version: string;
  workId: string;
  contributionWorkId: string;
  projectId: string;
  environmentId: string;
  threadId: string;
  runId: string;
  itemId: string;
  commit: string;
  pullRequests: { repository: string; number: number; url: string; commit: string }[];
  reason: string;
  verification: "accepted_result_and_shipped_commit_ancestry";
}
export interface LifecycleAuthority {
  kind?: string;
  workId?: string;
  source?: unknown;
  evidence?: string;
}
export interface TerminalProof {
  threadId: string;
  runId: string;
  itemId?: string;
  textHash?: string;
  status?: string;
}
type LifecycleBasis = {
  workId: string;
  basis: string;
  reason: string;
  recordedAt: string;
  source?: string;
  reportKey?: string | null;
  workerDeliveryId?: string;
  results?: TerminalProof[];
  authority?: LifecycleAuthority;
};
export type LifecycleResult =
  | { status: "done"; completion: "user-acceptance"; releaseIds: string[]; transfers?: never }
  | { status: "done" | "shipped"; completion: "delivery"; releaseIds: string[]; transfers?: never }
  | {
      status: "superseded";
      successorWorkId: string;
      transfers: { workId: string; scope: string }[];
    };
export type LifecycleReceipt = LifecycleBasis & LifecycleResult;
export type LifecycleCommandReceipt =
  | import("../task-closeout.ts").TaskCloseoutReceipt
  | BackgroundLifecycleReceipt
  | LifecycleReceipt
  | TaskReviewReceipt
  | ResumeAuthorization
  | {
      status: "cleanup-required";
      results?: TerminalProof[];
      workId: string;
      releaseIds: string[];
      reason: string;
      authority: LifecycleAuthority;
      recordedAt: string;
    }
  | {
      status: "held";
      workId: string;
      planItemId: string;
      projectIds: string[];
      reason: string;
      authority: LifecycleAuthority;
      recordedAt: string;
    };
export interface BackgroundLifecycleReceipt {
  status: "queued" | "running" | "blocked";
  requestId: string;
  workId: string;
  reason: string;
  recordedAt: string;
  input: import("./tool-contracts.ts").TotToolArguments["tot_lifecycle"];
  authority: LifecycleAuthority;
  basis: string;
}
export interface TaskReviewReceipt {
  kind: string;
  needs: string;
  recommendation?: string;
  status: string;
  workId: string;
  workersBasis: string;
  reason: string;
  results: TerminalProof[];
  authority: LifecycleAuthority;
  recordedAt: string;
}
export interface ResumeAuthorization {
  workId: string;
  threadId: string;
  runId: string;
  providerInstanceId: string;
  resetAt: string;
  status: string;
  armed: boolean;
  nativeRecovery: unknown;
  reason: string;
  blocker: string | null;
  constraints: string;
  authority: LifecycleAuthority;
  recordedAt: string;
  wakeKey?: string;
}
export type BudgetWait = DurableWake & {
  providerInstanceId: string;
  /** No reset time yet: bounded probes continue until the provider reports one. */
  probes?: number;
};
/** A failed run's budget state, kept until the native controls have actually been read once. */
export interface BudgetInspection {
  workId: string;
  environmentId: string;
  threadId: string;
  runId: string;
  phase: "pending" | "probing" | "armed" | "none" | "unknown" | "resumed" | "exhausted";
  nativeRecovery?: "pending" | "snoozed" | "released" | "manual";
  resumeCheckAt?: string;
  resumeFailures?: { attempts?: number; retryStartedAt?: string; exhaustedAt?: string };
  resumedRunId?: string;
  attempts: number;
  retryStartedAt?: string;
  exhaustedAt?: string;
  /** Times the provider was asked again for a reset time it had not reported. */
  probes?: number;
  nextAttemptAt?: string;
  resetAt?: string | null;
  error?: string;
  observedAt: string;
}
/** Tot's own coordinator provider hit a usage limit. */
export interface CoordinatorBudget {
  runId: string;
  phase: "waiting" | "armed" | "held" | "reset-passed" | "superseded" | "unknown";
  resetAt: string | null;
  probes: number;
  /** Failed attempts to arm the native control. */
  failures?: number;
  nextProbeAt?: string;
  error?: string;
  observedAt: string;
}
export interface CleanupOutcome {
  status: string;
  reason?: string;
  nextAction?: string;
  path?: string;
  head?: string;
  commonGitDir?: string;
  files?: { changedOrUntracked: number; ignored: number; ignoredGroups: Record<string, number> };
}
export interface CleanupOwner {
  workId: string;
  threadId: string;
  runId: string;
  taskId?: string;
}
export interface CleanupCandidate {
  path: string;
  branchRef: string;
  deliveredCommit: string;
  observedHead?: string;
  owners: CleanupOwner[];
  worktree: CleanupOutcome;
  localBranch: CleanupOutcome;
  remoteBranch: CleanupOutcome;
}
export interface CleanupReceipt {
  releaseId: string;
  required: boolean;
  status: string;
  candidates: CleanupCandidate[];
  reason: string;
  nextAction: string;
  scope?: CleanupOwner[];
  checkedAt?: string;
  inventoryComplete?: boolean;
}
export interface WorkerFact {
  phase: "pending" | "visible" | "exhausted";
  messageId: string;
  text: string;
  attempts: number;
  retryStartedAt?: string;
  exhaustedAt?: string;
  nextAttemptAt?: string;
  error?: string;
  visibleAt?: string;
}
export interface WorkerReport {
  /** When the conversation's queued notification about this result was accepted. */
  toldAt?: string;
  toldInputId?: string;
  acknowledgement?:
    | { kind: "visible-assessed-result"; messageId: string; acknowledgedAt: string }
    | { kind: "visible-terminal-result"; acknowledgedAt: string }
    | { kind: "coordinator-turn-completed"; acknowledgedAt: string }
    | { kind: "answered-result"; acknowledgedAt: string }
    | { kind: "superseded-visible-result"; reportKey: string; acknowledgedAt: string };
  key: string;
  event: WorkerEvent & { update: NonNullable<WorkerEvent["update"]> };
  phase: string;
  kind?: string;
  status?: string;
  text?: string;
  /** Tot's user-facing account of this exact result, separate from generated report packaging. */
  summary?: string;
  inputId?: string;
  messageId?: string;
  observedAt?: string;
  preparedAt?: string;
  deliveredAt?: string;
  source?: { sessionId: string; runId: string };
  terminal?: TerminalReport;
  terminalScan?: TerminalScan;
  /** The worker's own saved handoff for this exact run, shown beside its final report. */
  handoffReceiptId?: string;
  fact?: WorkerFact;
  context?: {
    workId: string;
    projectId?: string;
    project: string;
    title: string;
    request: string;
    requestDescription?: string;
    messageId: string;
    source: WorkSource | null;
    worker: Pick<WorkerRecord, "environmentId" | "threadId" | "runId">;
    done: string[];
    next: string[];
    parts: { label: string; state: string }[];
    ordered: { title: string; gate: string }[];
    shipment: { version: string; commit: string } | null;
  };
}

export interface ShipmentSettlementRecord {
  releaseId: string;
  environmentId?: string;
  threadId?: string;
  runId?: string;
  itemId?: string;
  verification?: string;
  status: string;
  reason?: string | null;
  acknowledgement?: unknown;
  checkedAt?: string;
  settledAt?: string | null;
  verifiedAt?: string;
  attemptedAt?: string;
}

export interface OrderedContinuationEvent {
  key: string;
  kind: "ordered-next";
  itemId: string;
  revision: number;
  action: "continue" | "ask";
  title: string;
  request: string;
  finishCriteria: string;
  workId: string | null;
  prerequisite: Pick<OrderedItem, "title" | "workId" | "completion"> | null;
  guidance: string;
}
