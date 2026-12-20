import type { McpTool } from "../shared/worker-mcp.ts";
import { briefingGuidance } from "../../backend/packages/shared/src/totProjectGuidance.ts";

const string = { type: "string" };
const choices = (...values: string[]) => ({ type: "string", enum: values });
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object", properties, required, additionalProperties: false,
});
const userEvidence = {
  type: "array", items: { ...string, minLength: 1, maxLength: 1000 }, minItems: 1, maxItems: 4,
  description: "Quote complete verified user lines for exact approvals, targets or limits. Exclude generated attachment captions and worker messages. Preserve exact wording.",
};
const clientRequestId = {
  ...string, maxLength: 256,
  description: "Use a stable ID and the same arguments on retry. A new ID can send another message.",
};

export const projectDelegateNext =
  "This launch status is a snapshot. Results queue behind your current turn and start a new turn automatically. Finish independent actions, then end this turn immediately. Do not wait, poll, repeat progress, or assume the task is still running.";

export const projectDelegateDescription =
  `Start one worker in this project. Launch independent tasks in parallel with distinct clientRequestIds. Retry an uncertain send with the same ID and arguments. Omit target for the saved worker model. For a requested change, choose a runnable providerInstanceId, model and options from orchestrator_capabilities. ${briefingGuidance} Use research or review for read-only work and implementation for authorized edits. Git writers default to separate worktrees from the refreshed origin default (cached when offline) or the assigned local commit. Use worktreeBase for an exact origin branch, local branch or commit. Use shared for Git edits only when the user explicitly requests that checkout. Keep unfinished local edits with their owner. Keep unfinished work with its owner. Start fresh after merge. Before integration refresh the default branch, reconcile drift in the worker checkout and recheck the result. Use predecessorTaskId for distinct dependent work or an authorized replacement. For independent parts of one PR launch writers with forIntegration:true, then pass their reviewed task IDs together in integrationTaskIds to one owner for conflict resolution, checks and PR delivery. Describe the outcome, relevant files and checks. Omit the parent conversation and full tool output. ${projectDelegateNext}`;

export const workerReferences = {
  attachmentNames: {
    type: "array", items: string, minItems: 1, maxItems: 100,
    description: "Select needed attachments by exact name or ID from the latest user message. After a worker completion, you can send that same worker files from its verified request. Omit local attachment paths.",
  },
  projectDocuments: {
    type: "array", items: string, minItems: 1, maxItems: 12,
    description: "Exact names of relevant project reference documents to include. Omit unrelated documents.",
  },
};

export const projectWorkerFollowupTool: McpTool = {
  name: "t3_thread_send",
  description: "Steer the existing owner in its bound checkout. Send the change and next action, not the original brief. Keep existing approvals and holds. Use userEvidence for exact new user decisions or applicable original approval when a completion wakes you. Set afterCurrent only for ordered work. Report whether Tot accepted the input for steering or queued it. Acceptance does not prove the provider has read it. Never resume stopped, held, dismissed or settled work. A replacesThreadId receipt means a new worker already accepted the request after merge. Use its childThreadId for follow-ups.",
  inputSchema: object({
    threadId: string,
    message: { ...string, minLength: 1, maxLength: 120_000, description: "Start with what to do now. Include only missing context, affected constraints and how to verify the change." },
    clientRequestId,
    userEvidence,
    ...workerReferences,
    afterCurrent: { type: "boolean", description: "Queue an authorized next step on this owner's thread after its current turn." },
  }, ["threadId", "message"]),
};

export const projectWorkerQuestionTool: McpTool = {
  name: "t3_pending_request_respond",
  description: "Answer an exact pending question from an owned worker with its threadId, requestId and answers. Use only answers supported by the assignment or supplied by the user. This cannot grant approvals.",
  inputSchema: object({ threadId: string, requestId: string, answers: { type: "object" } },
    ["threadId", "requestId", "answers"]),
};

// These tools ship with Tot's own V2 backend. Keep their stable input surface
// available when optional discovery fails. V2 still validates the exact caller,
// project, provider, arguments, ownership and access on every invocation.
export const projectOrchestrationTools: readonly McpTool[] = [
  projectWorkerFollowupTool,
  {
    name: "t3_pending_request_read",
    description: "Read the exact pending user question announced by your worker. Use t3_pending_request_respond to answer with verified user input.",
    inputSchema: object({ threadId: string, requestId: string }, ["requestId"]),
  },
  {
    name: "orchestrator_capabilities",
    description: "List the available orchestration providers, models, and model options.",
    inputSchema: object({}),
  },
  {
    name: "delegate_task",
    description: projectDelegateDescription,
    inputSchema: object({
      task: string,
      title: string,
      role: choices("implementation", "research", "review", "design", "test", "general"),
      isolation: choices("shared", "worktree"),
      worktreeBase: object({ type: choices("origin", "local"), ref: string }, ["type", "ref"]),
      userEvidence,
      ...workerReferences,
      predecessorTaskId: string,
      forIntegration: { type: "boolean", description: "Check and commit this part locally in an isolated worktree. One integration worker will own the combined PR." },
      integrationTaskIds: { type: "array", items: string, minItems: 2, maxItems: 8 },
      mode: choices("async"),
      clientRequestId,
      runtimeMode: choices("inherit", "approval-required", "auto-accept-edits", "auto", "full-access"),
      interactionMode: choices("inherit", "default", "plan"),
      target: object({
        driverKind: string,
        providerInstanceId: string,
        model: string,
        options: { type: "object", additionalProperties: { type: ["string", "boolean"] } },
      }),
    }, ["task"]),
  },
  {
    name: "task_status",
    description: "Read the result of one of your own delegates by taskId. Completion wakes this thread automatically. Do not poll running tasks.",
    inputSchema: object({ taskId: string }, ["taskId"]),
  },
  {
    name: "task_cancel",
    description: "Stop one of your own delegates by taskId.",
    inputSchema: object({ taskId: string, reason: string, clientRequestId: string }, ["taskId"]),
  },
];

export const projectOrchestrationTool = (name: string) =>
  projectOrchestrationTools.some((tool) => tool.name === name);
