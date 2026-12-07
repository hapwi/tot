import type { McpTool } from "../shared/worker-mcp.ts";
import { projectEvidencePractice } from "../project-evidence.ts";
import { briefingGuidance } from "../../backend/packages/shared/src/totProjectGuidance.ts";

const string = { type: "string" };
const choices = (...values: string[]) => ({ type: "string", enum: values });
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object", properties, required, additionalProperties: false,
});
const userEvidence = {
  type: "array", items: { ...string, minLength: 1, maxLength: 1000 }, minItems: 1, maxItems: 4,
  description: "Quote complete verified user lines for exact approvals, targets or limits. Do not quote worker messages or rewrite the user's words.",
};
const clientRequestId = {
  ...string, maxLength: 256,
  description: "Use a stable ID and the same arguments on retry. A new ID can send another message.",
};

export const projectDelegateDescription =
  `Start a worker owned by this project. ${briefingGuidance} Use research or review for read-only work and implementation for authorized edits. Git writers default to separate worktrees from the last fetched origin default or the assigned local commit. Use worktreeBase to fetch an exact remote branch or select a local branch or commit. Shared is for work that must use that checkout, including required uncommitted source. Keep an existing owner in its workspace. Use predecessorTaskId for distinct dependent work or an authorized replacement and integrationTaskIds only to combine independent committed results. Use a stable clientRequestId. Results return automatically.`;

const projectWorkerDeliveryGuidance =
  "Follow repository rules and the assigned scope. An investigation is read-only. For an explicitly authorized merge, verify the exact PR, required checks, approvals and holds. Opening or updating a PR does not authorize merging it. Source integration does not authorize release, deployment, installation or restart.";

export function projectWorkerBrief(
  task: string,
  thread: { id: string; projectId: string | null },
  workflow: string | null,
  evidence = "",
) {
  const reporting = `Report to ${thread.id} with t3_thread_send. Flag checkout mismatches before writing. Use projectUpdate "progress" for visible updates needing no reply, "report" for actionable results, decisions, blockers, failed or unknown outcomes, "coordination" for logistics the lead must act on, and "note" for activity-only logistics or verified recovery. Progress and notes do not wake the lead. Hand off findings and checks, plus the commit and PR if in scope.`;
  const group = thread.projectId?.startsWith("tot-group:")
    ? "Follow each member repository's rules and report its changes, branch and commit separately."
    : null;
  return [task.trim(), projectWorkerDeliveryGuidance, projectEvidencePractice, reporting, group, workflow, evidence].filter(Boolean).join("\n\n");
}

export const projectWorkerFollowupTool: McpTool = {
  name: "t3_thread_send",
  description: "Steer the existing owner in its bound checkout. Send the change and next action, not the original brief. Keep existing approvals and holds. Use userEvidence for exact new user decisions or applicable original approval when a completion wakes you. Set afterCurrent only for ordered work. Report the actual receipt. Never resume stopped, held, dismissed or settled work.",
  inputSchema: object({
    threadId: string,
    message: { ...string, minLength: 1, maxLength: 120_000, description: "Start with what to do now. Include only missing context, affected constraints and how to verify the change." },
    clientRequestId,
    userEvidence,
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
      predecessorTaskId: string,
      integrationTaskIds: { type: "array", items: string, minItems: 2, maxItems: 8 },
      mode: choices("async"),
      clientRequestId: string,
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
