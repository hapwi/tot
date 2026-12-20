// Generated from Tot's public MCP tool catalog by scripts/generate-tool-contracts.ts.
type ChatRecord0 = {
  instanceId: string;
  profileKey: string;
  id: string;
  name: string;
  kind: "app" | "plugin" | "mcp" | "skill";
};
type ChatRecord1 = {
  type: "event";
  event: "ci-failed" | "review-changed" | "conflict" | "pr-state" | "webhook";
  repository?: string;
  branch?: string;
  taskId?: string;
  maxRunsPerDay: number;
};
type ChatRecord2 = {
  action: "list" | "history" | "create" | "update" | "pause" | "resume" | "delete";
  id?: string;
  show?: boolean;
  clientRequestId?: string;
  evidence?: string;
  title?: string;
  prompt?: string;
  actAs?: string;
  projectId?: string;
  apps?: Array<ChatRecord0>;
  timeZone?: string;
  schedule?:
    | ChatRecord1
    | { type: "once"; runAt: string }
    | { type: "interval"; everyMs: number }
    | { type: "fixed_time"; timeOfDay: string; weekdays?: Array<number> };
};
type ChatRecord3 = {
  clientRequestId?: string;
  projectId?: string | null;
  action: "list" | "get" | "save" | "delete" | "send" | "read";
  message?: string;
  id?: string;
  threadId?: string;
  newThread?: boolean;
  evidence?: string;
  name?: string;
  description?: string;
  instructions?: string;
  icon?:
    | "acting"
    | "bot"
    | "football"
    | "soccer"
    | "basketball"
    | "fitness"
    | "health"
    | "heart"
    | "mail"
    | "chat"
    | "calendar"
    | "time"
    | "daily"
    | "tasks"
    | "notes"
    | "ideas"
    | "goals"
    | "research"
    | "news"
    | "reading"
    | "study"
    | "work"
    | "team"
    | "marketing"
    | "design"
    | "code"
    | "web"
    | "launch"
    | "security"
    | "chart"
    | "money"
    | "invest"
    | "crypto"
    | "shopping"
    | "travel"
    | "car"
    | "events"
    | "home"
    | "family"
    | "cooking"
    | "food"
    | "plants"
    | "nature"
    | "music"
    | "photo"
    | "gaming";
  color?:
    | "slate"
    | "red"
    | "orange"
    | "amber"
    | "green"
    | "teal"
    | "blue"
    | "indigo"
    | "violet"
    | "pink";
  routineIds?: Array<string>;
  apps?: Array<ChatRecord0>;
  limit?: number;
  files?: { [key: string]: string };
};
type ChatRecord4 = {
  action: "pause" | "stop" | "resume";
  threadId: string;
  runId: string;
  environmentId?: string;
  evidence: string;
};
type ChatRecord5 = {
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
type ChatRecord6 = {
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
type ChatRecord7 = {
  taskId: string;
  paths: Array<string>;
  result: { threadId: string; runId: string; itemId: string };
  prUrl?: string;
  caption?: string;
};
type ChatRecord10 = {
  action:
    | "complete"
    | "close-out"
    | "supersede"
    | "bind-hold"
    | "assign-cleanup"
    | "authorize-resume"
    | "require-review";
  requestId: string;
  workId: string;
  workIds?: Array<string>;
  reason: string;
  evidence: string;
  successorWorkId?: string;
  planItemId?: string;
  planVersion?: number;
  threadId?: string;
  runId?: string;
  providerInstanceId?: string;
  releaseIds?: Array<string>;
  review?: { kind: "device" | "decision" | "user-test"; needs: string; recommendation?: string };
  results?: Array<{ threadId: string; runId: string; itemId?: string }>;
  transfers?: Array<{ workId: string; scope: string }>;
};
type ChatRecord11 = {
  kind: "review" | "input" | "result" | "progress" | "no-change";
  status: "needs-input" | "completed" | "blocked" | "failed" | "local-review" | "running";
  summary: string;
  requestDescription?: string;
  workId?: string;
};
type ChatRecord12 = {
  id: string;
  title: string;
  request: string;
  finishCriteria: string;
  gate: "continue" | "check" | "stopped" | "deferred" | "cancelled";
  completion: "outcome" | "shipment";
  projectIds?: Array<string>;
  workId?: string | null;
};
type ChatRecord13 = {
  taskId?: string;
  gate?: "continue" | "check" | "stopped" | "deferred" | "cancelled";
  offset?: number;
  version?: number;
  evidence?: string;
  items?: Array<ChatRecord12>;
};
type ChatRecord14 = {
  releaseId: string;
  workId: string;
  threadId: string;
  runId: string;
  itemId: string;
  commit: string;
  reason: string;
};
type ChatRecord15 = {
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
type ChatRecord16 = {
  projectId: string;
  path: string;
  branch: string;
  discardLocalChanges?: boolean;
  expectedHead: string;
  deliveredCommit: string;
  threadIds: Array<string>;
};
type ChatRecord17 = {
  releaseId?: string;
  workId?: string;
  evidence?: string;
  cleanupRemoteBranch?: boolean;
  target?: ChatRecord16;
  workers?: Array<{ workId: string; threadId: string; runId: string }>;
};
type ChatRecord18 = {
  workId: string;
  threadId: string;
  anchorRunId: string;
  latestRunId: string;
  originalTerminalItemId: string;
  scopeEvidence: string;
  links: Array<{ runId: string; itemId: string; senderThreadId: string }>;
};
type ChatRecord19 = {
  key: string;
  files: Array<string>;
  integrationOwnerWorkId: string;
  dependsOn: Array<string>;
};
type ChatRecord20 = {
  peerHandoff?: ChatRecord18;
  intendedBehavior: string;
  context: string;
  userEvidence?: Array<string>;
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
  coordination?: ChatRecord19;
};
type ChatRecord21 = {
  kind:
    | "current"
    | "memory"
    | "projects"
    | "workers"
    | "active-workers"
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
type ChatRecord22 = {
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
type ChatRecord23 = {
  routeId: string;
  projectId: string;
  workspaceRoot: string;
  intent: "new" | "continue" | "reopen";
  message: string;
  title?: string;
  targetVersion?: string;
  threadId?: string;
  assignmentWorkId?: string;
  contract: ChatRecord22;
  purpose?: "shipment";
  workspaceStrategy?: { [key: string]: unknown };
  coordination?: ChatRecord19;
  modelSelection?: { [key: string]: unknown };
};
type ChatRecord24 = {
  id: string;
  label: string;
  state: string;
  next?: string;
  ownerWorkId?: string;
  evidenceItemId?: string;
};
type ChatRecord25 = {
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
  parts?: Array<ChatRecord24>;
};
type ChatRecord26 = {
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
type ChatRecord27 = {
  status: "completed" | "blocked" | "failed";
  evidence: string;
  workId?: string;
  results?: Array<{ threadId: string; runId: string; itemId: string }>;
  review?: {
    kind: "device" | "decision" | "user-test";
    needs: string;
    recommendation?: string;
  } | null;
};
export type TotToolArguments = {
  tot_routine: ChatRecord2;
  tot_act_as: ChatRecord3;
  tot_groups: { action: "list" | "read" | "post" | "create"; id?: string; text?: string; name?: string; members?: string[]; project?: string; goal?: string };
  tot_ui_theme: {
    action: "read" | "append" | "set" | "undo" | "reset";
    offset?: number;
    revision?: string;
    css?: string;
    evidence?: string;
  };
  tot_run: { projectId: string; command: string; waitFor?: string; waitSeconds?: number };
  tot_project_status: { projectId: string; localOnly?: boolean; production?: boolean };
  tot_project_unregister: {
    projectId: string;
    environmentId: string;
    confirmTitle: string;
    evidence: string;
  };
  tot_process: { action: "list" | "read" | "stop"; id?: string };
  tot_agent_control: ChatRecord4;
  tot_work: { threadId?: string; requestId?: string; query?: string; offset?: number };
  tot_task_activity: ChatRecord5;
  tot_wake: ChatRecord6;
  tot_attach_proof: ChatRecord7;
  tot_attach_image: { paths: Array<string>; caption?: string };
  tot_office: {
    action: "open" | "schema" | "call" | "save" | "close" | "delete" | "restore";
    path: string;
    attachment?: boolean;
    operation?: string;
    params?: string;
    revision?: string;
    restoreKey?: string;
  };
  tot_attach_file: { paths: Array<string>; caption?: string };
  tot_task_pr: { action: "link" | "unlink" | "read"; taskId?: string; url?: string };
  tot_lifecycle: ChatRecord10;
  tot_task_update: ChatRecord11;
  tot_followthrough: ChatRecord13;
  tot_release_coverage: ChatRecord14;
  tot_select_shipment_target: {
    workId: string;
    projectId: string;
    version: string;
    policyEvidence: string;
  };
  tot_record_shipment: ChatRecord15;
  tot_cleanup: ChatRecord17;
  tot_worker_questions: {};
  tot_answer_worker_question: {
    key: string;
    schemaHash: string;
    answers: { [key: string]: unknown };
  };
  tot_prepare_brief: ChatRecord20;
  tot_context: ChatRecord21;
  tot_chat_handoff_ack: { epoch: string };
  tot_route: ChatRecord23;
  tot_route_receipt: { routeId: string };
  tot_open: { requestId: string; target: { [key: string]: unknown } };
  tot_open_receipt: { requestId: string };
  tot_progress: ChatRecord25;
  tot_reconcile_checks: {
    workId: string;
    threadId: string;
    runId: string;
    itemIds?: Array<string>;
  };
  tot_worker_activity: ChatRecord26;
  tot_outcome: ChatRecord27;
  tot_remember: { envelope: string };
};
export type TotToolName = keyof TotToolArguments;
export type TotToolCall = { [K in TotToolName]: [name: K, args: TotToolArguments[K]] }[TotToolName];
