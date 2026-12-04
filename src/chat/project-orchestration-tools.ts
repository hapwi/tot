import type { McpTool } from "../shared/worker-mcp.ts";

const string = { type: "string" };
const choices = (...values: string[]) => ({ type: "string", enum: values });
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object", properties, required, additionalProperties: false,
});

export const projectDelegateDescription =
  "Start a native subagent owned by this project conversation. Use research, review, or test for independent checks, isolated experiments, or a separate judge. Use worktree isolation when the task writes or requires a clean checkout. For ongoing implementation, delegate to the owning worker and send related follow-ups there. Use a stable clientRequestId. Results return to this conversation automatically.";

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
      predecessorTaskId: string,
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
