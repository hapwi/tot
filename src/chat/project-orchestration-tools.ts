import type { McpTool } from "../shared/worker-mcp.ts";

const string = { type: "string" };
const choices = (...values: string[]) => ({ type: "string", enum: values });
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object", properties, required, additionalProperties: false,
});

export const projectDelegateDescription =
  "Start a Tot worker owned by this project conversation. For role implementation in Git, the default is a separate checkout at local HEAD. Set worktreeBase for a requested remote branch, local branch or commit. Give the owner the approved outcome and checks. Use userEvidence for exact approvals and limits. Send related changes to the existing owner. Use predecessorTaskId for distinct dependent work or an authorized replacement when the owner is genuinely unavailable. Reserve integrationTaskIds for combining multiple independent committed results. Use shared only for requested shared work or read-only checks. Use a stable clientRequestId. Results return automatically.";

const projectWorkerDeliveryGuidance =
  "Follow the repository rules. Complete the focused checks and any explicitly authorized source integration yourself. For a merge, confirm the exact PR, required checks and all approvals and holds. Opening or updating a PR does not authorize merging it. Source integration does not authorize release, deployment, installation or restart.";

export function projectWorkerBrief(
  task: string,
  thread: { id: string; projectId: string | null },
  workflow: string | null,
) {
  const reporting = `Use t3_thread_send to ${thread.id}. Flag checkout mismatches before writing. Promptly share material progress, reproducible bugs, failed tests and real blockers. For a failed, blocked or unknown outcome give the request, action or tool, observed error or status, evidence and reproduction, recovery tried, and next step or exact unblocker. Omit secrets and unverified causes. Where projectUpdate is available, use "report" for these updates, "coordination" for logistics the lead must act on, and "note" for record-only logistics or verified recovery. An unknown outcome still needs a report. Give checks, commit and PR in the final handoff.`;
  const group = thread.projectId?.startsWith("tot-group:")
    ? "Follow each member repository's rules and report its changes, branch and commit separately."
    : null;
  return [task.trim(), projectWorkerDeliveryGuidance, reporting, group, workflow].filter(Boolean).join("\n\n");
}

// These four tools ship with Tot's own V2 backend. Keep their stable input surface
// available when optional discovery fails. V2 still validates the exact caller,
// project, provider, arguments, ownership and access on every invocation.
export const projectOrchestrationTools: readonly McpTool[] = [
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
      userEvidence: { type: "array", items: { ...string, maxLength: 1000 }, minItems: 1, maxItems: 4 },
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
