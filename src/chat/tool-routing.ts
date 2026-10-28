import type { McpTool } from "../shared/worker-mcp.ts";

/** Project setup must use the requested host folder, never the backend's default directory. */
export function projectRegistrationTool(tool: McpTool): McpTool {
  if (tool.name !== "t3_project_create") return tool;
  return {
    ...tool,
    description:
      "Register an authorized project in Tot's project list at its exact absolute host workspaceRoot. Set createWorkspaceRootIfMissing:true to create that folder. Reuse an existing registration; never omit the path or guess a different folder. Use this tool, not browser-only HTTP endpoints. Implementation then uses Tot's bound project worker.",
    inputSchema: {
      ...tool.inputSchema,
      required: [...new Set([
        ...(Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required : []),
        "workspaceRoot",
      ])],
    },
  };
}

/** Tot's coordinator has no shell. Its native child and project-worker routes are distinct. */
export function coordinatorTool(tool: McpTool): McpTool {
  if (tool.name === "delegate_task")
    return {
      ...tool,
      description:
        "Start a private Tot child for authorized research, browser investigation or host/SSH checks. It has native execution tools; no project needed. Use mode:'async' and stable clientRequestId, then end the turn; completion wakes Tot. Omit target/runtimeMode to inherit; no catalog lookup needed for inherited settings. Do not substitute spawn_agent or worker_delegate_task. Pass only the bounded task and missing context. Project changes use worker_*.",
    };
  if (tool.name === "t3_thread_send")
    return {
      ...tool,
      description:
        "Continue this request's accepted private research child by exact threadId. New review rounds use delegate_task. Project follow-ups use worker_t3_thread_send.",
    };
  return tool;
}

export function projectTool(tool: McpTool): McpTool {
  const description =
    tool.name === "t3_thread_send"
      ? "Steer or continue the existing accepted project worker. Use mode:'auto', its exact threadId and only the changed instruction; no new brief or conversation dump. Retains task ownership and permission gates. New independent work uses tot_prepare_brief then worker_t3_thread_launch. Workers browse in a hidden host browser; to show the user a page, open it yourself with tot_browser_open once the worker reports it ready, never delegate the opening or substitute a link."
      : tool.name === "t3_thread_launch"
        ? "Start an accepted project assignment. Pass projectId and the briefId from tot_prepare_brief; do not copy the brief. Inherit settings unless the user selects a target. Related follow-ups use worker_t3_thread_send; private research/host checks use delegate_task. Workers browse in a hidden host browser; to show the user a page, open it yourself with tot_browser_open once the worker reports it ready, never delegate the opening or substitute a link."
        : `Project tool. ${tool.description ?? ""}`;
  return { ...tool, name: `worker_${tool.name}`, description };
}
