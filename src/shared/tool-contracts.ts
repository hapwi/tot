// Generated from Tot's public MCP tool catalog by scripts/generate-tool-contracts.ts.
type ChatRecord0 = {
  taskId: string;
  action?: "working" | "idle" | "rename" | "done" | "resume";
  requestId?: string;
  revision?: number;
  title?: string;
  reason?: string;
  evidence?: string;
  workerThreadId?: string;
};
type ChatRecord1 = {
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
type ChatRecord2 = {
  taskId: string;
  paths: Array<string>;
  result: { threadId: string; runId: string; itemId: string };
  prUrl?: string;
  caption?: string;
};
type ChatRecord3 = {
  action:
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
type ChatRecord4 = {
  kind: "review" | "input" | "result" | "progress" | "no-change";
  status: "needs-input" | "completed" | "blocked" | "failed" | "local-review" | "running";
  summary: string;
};
type ChatRecord5 = {
  id: string;
  title: string;
  request: string;
  finishCriteria: string;
  gate: "continue" | "check" | "stopped" | "deferred" | "cancelled";
  completion: "outcome" | "shipment";
  projectIds?: Array<string>;
  workId?: string | null;
};
type ChatRecord6 = {
  releaseId: string;
  workId: string;
  threadId: string;
  runId: string;
  itemId: string;
  commit: string;
  reason: string;
};
type ChatRecord7 = {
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
type ChatRecord8 = {
  releaseId: string;
  workId?: string;
  evidence?: string;
  workers?: Array<{ workId: string; threadId: string; runId: string }>;
};
type ChatRecord9 = {
  workId: string;
  threadId: string;
  anchorRunId: string;
  latestRunId: string;
  originalTerminalItemId: string;
  scopeEvidence: string;
  links: Array<{ runId: string; itemId: string; senderThreadId: string }>;
};
type ChatRecord10 = {
  key: string;
  files: Array<string>;
  integrationOwnerWorkId: string;
  dependsOn: Array<string>;
};
type ChatRecord11 = {
  peerHandoff?: ChatRecord9;
  intendedBehavior: string;
  context: string;
  acceptanceCriteria: Array<string>;
  projectId?: string;
  targetVersion?: string;
  feedbackIds?: Array<string>;
  coordination?: ChatRecord10;
};
type ChatRecord12 = {
  kind:
    | "current"
    | "memory"
    | "projects"
    | "workers"
    | "work"
    | "preferences"
    | "workflow"
    | "reply";
  query?: string;
  projectId?: string;
  workId?: string;
  before?: string;
  limit?: number;
};
type ChatRecord13 = {
  routeId: string;
  projectId: string;
  workspaceRoot: string;
  intent: "new" | "continue" | "reopen";
  message: string;
  title?: string;
  targetVersion?: string;
  threadId?: string;
  assignmentWorkId?: string;
  purpose?: "shipment";
  workspaceStrategy?: { [key: string]: unknown };
  coordination?: ChatRecord10;
  modelSelection?: { [key: string]: unknown };
};
type ChatRecord14 = {
  id: string;
  label: string;
  state: string;
  next?: string;
  ownerWorkId?: string;
  evidenceItemId?: string;
};
type ChatRecord15 = {
  requestId: string;
  goalWorkId: string;
  projectId: string;
  version: number;
  title: string;
  summary: string;
  stage: string;
  done: Array<{ text: string; evidence: { threadId: string; runId: string; itemId: string } }>;
  next: Array<string>;
  parts?: Array<ChatRecord14>;
};
type ChatRecord16 = {
  workId: string;
  threadId: string;
  runId: string;
  scope?: "run" | "thread";
  recent?: boolean;
  afterPosition?: number;
  itemId?: string;
  textOffset?: number;
};
type ChatRecord17 = {
  status: "completed" | "blocked" | "failed";
  evidence: string;
  workId?: string;
  results?: Array<{ threadId: string; runId: string; itemId: string }>;
  review?: { kind: "device" | "decision" | "user-test"; needs: string } | null;
};
export type TotToolArguments = {
  tot_routine: Record<string, unknown>;
  tot_task_activity: ChatRecord0;
  tot_wake: ChatRecord1;
  tot_attach_proof: ChatRecord2;
  tot_attach_image: { paths: Array<string>; caption?: string };
  tot_task_pr: { action: "link" | "unlink" | "read"; taskId?: string; url?: string };
  tot_lifecycle: ChatRecord3;
  tot_task_update: ChatRecord4;
  tot_followthrough: {
    offset?: number;
    version?: number;
    evidence?: string;
    items?: Array<ChatRecord5>;
  };
  tot_release_coverage: ChatRecord6;
  tot_select_shipment_target: {
    workId: string;
    projectId: string;
    version: string;
    policyEvidence: string;
  };
  tot_record_shipment: ChatRecord7;
  tot_cleanup: ChatRecord8;
  tot_worker_questions: {};
  tot_answer_worker_question: {
    key: string;
    schemaHash: string;
    answers: { [key: string]: unknown };
  };
  tot_prepare_brief: ChatRecord11;
  tot_context: ChatRecord12;
  tot_chat_handoff_ack: { epoch: string };
  tot_route: ChatRecord13;
  tot_route_receipt: { routeId: string };
  tot_open: { requestId: string; target: { [key: string]: unknown } };
  tot_open_receipt: { requestId: string };
  tot_progress: ChatRecord15;
  tot_worker_activity: ChatRecord16;
  tot_outcome: ChatRecord17;
  tot_remember: { envelope: string };
};
export type TotToolName = keyof TotToolArguments;
export type TotToolCall = { [K in TotToolName]: [name: K, args: TotToolArguments[K]] }[TotToolName];
