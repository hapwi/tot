// Generated from Tot's public MCP tool catalog by scripts/generate-tool-contracts.ts.
import type { AppReference } from "./app-references.ts";

type ChatRecord0 = {
  action: "list" | "history" | "create" | "update" | "pause" | "resume" | "delete";
  id?: string;
  clientRequestId?: string;
  evidence?: string;
  title?: string;
  prompt?: string;
  actAs?: string;
  projectId?: string;
  apps?: AppReference[];
  timeZone?: string;
  schedule?:
    | { type: "once"; runAt: string }
    | { type: "interval"; everyMs: number }
    | { type: "fixed_time"; timeOfDay: string; weekdays?: Array<number> };
};
type ChatRecord1 = {
  taskId: string;
  action?:
    | "read"
    | "working"
    | "idle"
    | "rename"
    | "done"
    | "resume"
    | "amend"
    | "accept"
    | "reopen"
    | "dismiss"
    | "restore"
    | "override-status"
    | "clear-status";
  status?:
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
  userWorkId?: string;
  requestId?: string;
  revision?: number;
  title?: string;
  reason?: string;
  evidence?: string;
  workerThreadId?: string;
  changeScope?: string;
};
type ChatRecord2 = {
  workId: string;
  threadId?: string;
  runId?: string;
  kind?: "timer" | "prerequisite";
  identity?: string;
  reason?: string;
  at?: string;
  timeZone?: string;
  dependsOn?: Array<string>;
};
type ChatRecord3 = {
  taskId: string;
  paths: Array<string>;
  result: { threadId: string; runId: string; itemId: string };
  prUrl?: string;
  caption?: string;
};
type ChatRecord4 = {
  action:
    | "close-out"
    | "complete"
    | "supersede"
    | "bind-hold"
    | "assign-cleanup"
    | "authorize-resume"
    | "require-review";
  requestId: string;
  workId: string;
  reason: string;
  evidence: string;
  successorWorkId?: string;
  planItemId?: string;
  planVersion?: number;
  threadId?: string;
  runId?: string;
  providerInstanceId?: string;
  releaseIds?: Array<string>;
  review?: { kind: "device" | "decision" | "user-test"; needs: string };
  results?: Array<{ threadId: string; runId: string; itemId?: string }>;
  transfers?: Array<{ workId: string; scope: string }>;
};
type ChatRecord5 = {
  kind: "review" | "input" | "result" | "progress" | "no-change";
  status: "needs-input" | "completed" | "blocked" | "failed" | "local-review" | "running";
  summary: string;
  requestDescription?: string;
  workId?: string;
};
type ChatRecord6 = {
  id: string;
  title: string;
  request: string;
  finishCriteria: string;
  gate: "continue" | "check" | "stopped" | "deferred" | "cancelled";
  completion: "outcome" | "shipment";
  projectIds?: Array<string>;
  workId?: string | null;
};
type ChatRecord7 = {
  taskId?: string;
  gate?: "continue" | "check" | "stopped" | "deferred" | "cancelled";
  offset?: number;
  version?: number;
  evidence?: string;
  items?: Array<ChatRecord6>;
};
type ChatRecord8 = {
  releaseId: string;
  workId: string;
  threadId: string;
  runId: string;
  itemId: string;
  commit: string;
  reason: string;
};
type ChatRecord9 = {
  workId: string;
  projectId: string;
  threadId: string;
  runId: string;
  itemId: string;
  repository: string;
  commit: string;
  version: string;
  summary: string;
  changes: Array<string>;
  checks: Array<string>;
};
type ChatRecord10 = {
  releaseId?: string;
  cleanupRemoteBranch?: boolean;
  target?: {
    projectId: string;
    path: string;
    branch: string;
    expectedHead: string;
    deliveredCommit: string;
    threadIds: Array<string>;
    discardLocalChanges?: boolean;
  };
  workId?: string;
  evidence?: string;
  workers?: Array<{ workId: string; threadId: string; runId: string }>;
};
type ChatRecord11 = {
  workId: string;
  threadId: string;
  anchorRunId: string;
  latestRunId: string;
  originalTerminalItemId: string;
  scopeEvidence: string;
  links: Array<{ runId: string; itemId: string; senderThreadId: string }>;
};
type ChatRecord12 = {
  key: string;
  files: Array<string>;
  integrationOwnerWorkId: string;
  dependsOn: Array<string>;
};
type ChatRecord13 = {
  peerHandoff?: ChatRecord11;
  intendedBehavior: string;
  context: string;
  acceptanceCriteria: Array<string>;
  questions?: Array<string>;
  constraints?: Array<string>;
  checkCommands?: Array<string>;
  checksNotApplicable?: string;
  readOnly?: boolean;
  environmentId?: string;
  projectId?: string;
  targetVersion?: string;
  feedbackIds?: Array<string>;
  coordination?: ChatRecord12;
};
type ChatRecord14 = {
  kind:
    | "current"
    | "memory"
    | "projects"
    | "workers"
    | "work"
    | "preferences"
    | "workflow"
    | "guide"
    | "reply"
    | "recovery"
    | "apps"
    | "usage";
  query?: string;
  projectId?: string;
  workId?: string;
  before?: string;
  limit?: number;
};
type ChatRecord15 = {
  version: 1;
  workId: string;
  projectId: string;
  workspaceRoot: string;
  goal: string;
  scope: Array<string>;
  constraints: Array<string>;
  doneWhen: Array<string>;
  requiredEvidence: {
    checks: "required" | "not-applicable";
    reason?: string;
    commands?: Array<string>;
  };
  readOnly?: true;
};
type ChatRecord16 = {
  routeId: string;
  projectId: string;
  workspaceRoot: string;
  intent: "new" | "continue" | "reopen";
  message: string;
  title?: string;
  targetVersion?: string;
  threadId?: string;
  assignmentWorkId?: string;
  contract: ChatRecord15;
  purpose?: "shipment";
  workspaceStrategy?: { [key: string]: unknown };
  coordination?: ChatRecord12;
  modelSelection?: { [key: string]: unknown };
};
type ChatRecord17 = {
  id: string;
  label: string;
  state: string;
  next?: string;
  ownerWorkId?: string;
  evidenceItemId?: string;
};
type ChatRecord18 = {
  decisions?: Array<string>;
  risks?: Array<string>;
  requestId: string;
  goalWorkId: string;
  projectId: string;
  version: number;
  title: string;
  summary: string;
  stage: string;
  done: Array<{ text: string; evidence: { threadId: string; runId: string; itemId: string } }>;
  next: Array<string>;
  parts?: Array<ChatRecord17>;
};
type ChatRecord19 = {
  workId: string;
  threadId: string;
  runId: string;
  scope?: "run" | "thread";
  recent?: boolean;
  replay?: boolean;
  afterPosition?: number;
  itemId?: string;
  textOffset?: number;
};
type ChatRecord20 = {
  status: "completed" | "blocked" | "failed";
  evidence: string;
  workId?: string;
  results?: Array<{ threadId: string; runId: string; itemId: string }>;
  review?: { kind: "device" | "decision" | "user-test"; needs: string } | null;
};
export type TotToolArguments = {
  tot_agent_control: {
    action: "pause" | "stop" | "resume";
    threadId: string;
    runId: string;
    environmentId?: string;
    evidence: string;
  };
  tot_routine: ChatRecord0;
  tot_tasks: { query?: string; projectId?: string; offset?: number; includeHistory?: boolean };
  tot_task_activity: ChatRecord1;
  tot_wake: ChatRecord2;
  tot_attach_proof: ChatRecord3;
  tot_attach_image: { paths: Array<string>; caption?: string };
  tot_task_pr: { action: "link" | "unlink" | "read"; taskId?: string; url?: string };
  tot_lifecycle: ChatRecord4;
  tot_task_update: ChatRecord5;
  tot_followthrough: ChatRecord7;
  tot_release_coverage: ChatRecord8;
  tot_select_shipment_target: {
    workId: string;
    projectId: string;
    version: string;
    policyEvidence: string;
  };
  tot_record_shipment: ChatRecord9;
  tot_cleanup: ChatRecord10;
  tot_worker_questions: {};
  tot_answer_worker_question: {
    key: string;
    schemaHash: string;
    answers: { [key: string]: unknown };
  };
  tot_prepare_brief: ChatRecord13;
  tot_context: ChatRecord14;
  tot_chat_handoff_ack: { epoch: string };
  tot_route: ChatRecord16;
  tot_route_receipt: { routeId: string };
  tot_open: { requestId: string; target: { [key: string]: unknown } };
  tot_open_receipt: { requestId: string };
  tot_progress: ChatRecord18;
  tot_reconcile_checks: { workId: string; threadId: string; runId: string; itemIds?: string[] };
  tot_worker_activity: ChatRecord19;
  tot_outcome: ChatRecord20;
  tot_remember: { envelope: string };
};
export type TotToolName = keyof TotToolArguments;
export type TotToolCall = { [K in TotToolName]: [name: K, args: TotToolArguments[K]] }[TotToolName];
