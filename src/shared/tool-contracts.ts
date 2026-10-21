import type { PeerHandoffSelection } from "./routing.ts";
// Generated from Tot's public MCP tool catalog by scripts/generate-tool-contracts.ts.
type ChatRecord0 = {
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
type ChatRecord1 = {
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
type ChatRecord2 = {
  kind: "review" | "input" | "result" | "progress" | "no-change";
  status: "needs-input" | "completed" | "blocked" | "failed" | "local-review" | "running";
  summary: string;
};
type ChatRecord3 = {
  id: string;
  title: string;
  request: string;
  finishCriteria: string;
  gate: "continue" | "check" | "stopped" | "deferred" | "cancelled";
  completion: "outcome" | "shipment";
  projectIds?: Array<string>;
  workId?: string | null;
};
type ChatRecord4 = {
  releaseId: string;
  workId: string;
  threadId: string;
  runId: string;
  itemId: string;
  commit: string;
  reason: string;
};
type ChatRecord5 = {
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
type ChatRecord6 = {
  key: string;
  files: Array<string>;
  integrationOwnerWorkId: string;
  dependsOn: Array<string>;
};
type ChatRecord7 = {
  peerHandoff?: PeerHandoffSelection;
  intendedBehavior: string;
  context: string;
  acceptanceCriteria: Array<string>;
  projectId?: string;
  targetVersion?: string;
  feedbackIds?: Array<string>;
  coordination?: ChatRecord6;
};
type ChatRecord8 = {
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
type ChatRecord9 = {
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
  coordination?: ChatRecord6;
  modelSelection?: { [key: string]: unknown };
};
type ChatRecord10 = {
  id: string;
  label: string;
  state: string;
  next?: string;
  ownerWorkId?: string;
  evidenceItemId?: string;
};
type ChatRecord11 = {
  requestId: string;
  goalWorkId: string;
  projectId: string;
  version: number;
  title: string;
  summary: string;
  stage: string;
  done: Array<{ text: string; evidence: { threadId: string; runId: string; itemId: string } }>;
  next: Array<string>;
  parts?: Array<ChatRecord10>;
};
type ChatRecord12 = {
  workId: string;
  threadId: string;
  runId: string;
  scope?: "run" | "thread";
  recent?: boolean;
  afterPosition?: number;
  itemId?: string;
  textOffset?: number;
};
type ChatRecord13 = {
  status: "completed" | "blocked" | "failed";
  evidence: string;
  workId?: string;
  review?: { kind: "device" | "decision" | "user-test"; needs: string } | null;
};
export type TotToolArguments = {
  tot_wake: ChatRecord0;
  tot_lifecycle: ChatRecord1;
  tot_task_update: ChatRecord2;
  tot_followthrough: {
    offset?: number;
    version?: number;
    evidence?: string;
    items?: Array<ChatRecord3>;
  };
  tot_release_coverage: ChatRecord4;
  tot_select_shipment_target: {
    workId: string;
    projectId: string;
    version: string;
    policyEvidence: string;
  };
  tot_record_shipment: ChatRecord5;
  tot_cleanup: {
    releaseId: string;
    workers?: Array<{ workId: string; threadId: string; runId: string }>;
  };
  tot_worker_questions: {};
  tot_answer_worker_question: {
    key: string;
    schemaHash: string;
    answers: { [key: string]: unknown };
  };
  tot_prepare_brief: ChatRecord7;
  tot_context: ChatRecord8;
  tot_chat_handoff_ack: { epoch: string };
  tot_route: ChatRecord9;
  tot_route_receipt: { routeId: string };
  tot_open: { requestId: string; target: { [key: string]: unknown } };
  tot_open_receipt: { requestId: string };
  tot_progress: ChatRecord11;
  tot_worker_activity: ChatRecord12;
  tot_outcome: ChatRecord13;
  tot_remember: { envelope: string };
};
export type TotToolName = keyof TotToolArguments;
export type TotToolCall = { [K in TotToolName]: [name: K, args: TotToolArguments[K]] }[TotToolName];
