import type { McpTool } from "../shared/worker-mcp.ts";
import { briefingGuidance } from "../shared/briefing.ts";

/** Project setup must use the requested host folder, never the backend's default directory. */
export function projectRegistrationTool(tool: McpTool): McpTool {
  if (tool.name !== "t3_project_create") return tool;
  return {
    ...tool,
    description:
      "Register an authorized project in Tot's project list at its exact absolute host workspaceRoot. Set createWorkspaceRootIfMissing:true to create that folder. Reuse an existing registration; never omit the path or guess a different folder. Use this tool, not browser-only HTTP endpoints. Implementation then uses Tot's bound project worker.",
    inputSchema: {
      ...tool.inputSchema,
      required: [
        ...new Set([
          ...(Array.isArray(tool.inputSchema?.required) ? tool.inputSchema.required : []),
          "workspaceRoot",
        ]),
      ],
    },
  };
}

export function withoutDeliveryMode(tool: McpTool): McpTool {
  const schema = tool.inputSchema;
  if (!schema || typeof schema.properties !== "object" || schema.properties === null)
    return tool;
  const { mode: _mode, ...properties } = schema.properties as Record<string, unknown>;
  return { ...tool, inputSchema: { ...schema, properties } };
}

/** Tot's coordinator has no shell. Its native child and project-worker routes are distinct. */
export function coordinatorTool(tool: McpTool): McpTool {
  if (tool.name === "delegate_task")
    return {
      ...tool,
      description:
        "Start a private Tot child for authorized research, browser investigation or host/SSH checks. It has native execution tools; no project needed. Use mode:'async' and stable clientRequestId, then end the turn; completion wakes Tot. Omit target/runtimeMode to inherit; no catalog lookup needed for inherited settings. Do not substitute spawn_agent or worker_delegate_task. Pass only the bounded task and missing context. Project changes use worker_*.",
    };
  if (tool.name === "task_status")
    return {
      ...tool,
      description: `${tool.description ?? ""} On a usage limit, report usageLimitResetAt when available. Read tot_usage for the account's limiting window if needed. Keep an authorized reset routine tied to the limiting window.`,
    };
  if (tool.name === "task_cancel")
    return {
      ...tool,
      description: `${tool.description ?? ""} Cancel the whole child only when the user stops its whole assigned outcome. A narrower instruction such as "do not contact support yet" removes that action, not authorized account reading or other unfinished work. Send the constraint to the exact child with t3_thread_send. If cancellation is necessary to stop the restricted action safely, confirm it stopped and continue the remaining authorized scope yourself or in a bounded replacement; do not abandon the rest or claim it completed.`,
    };
  if (tool.name === "t3_thread_send")
    return {
      ...withoutDeliveryMode(tool),
      description:
        "Steer this request's accepted private child by exact threadId, or continue it immediately if idle. When active steering would interrupt work, the follow-up queues on that child. Report the delivery from its receipt. If a new message is a related correction, select the child's original retained owner with tot_requests read/focus; if blocked and the user resolved it, use resume with exact user evidence before focus; do not launch a replacement. A rejected follow-up does not stop the existing child: report the send outcome separately from its running state. New review rounds use delegate_task. Project follow-ups use worker_t3_thread_send.",
    };
  return tool;
}

export function projectTool(tool: McpTool): McpTool {
  const description =
    tool.name === "t3_thread_send"
      ? `Steer or continue the existing accepted project worker. Use its exact threadId and only the changed instruction. The tool steers in place, queues while the provider is busy, or starts an idle worker; no new brief or conversation dump. ${briefingGuidance} Retains task ownership and permission gates. Pass label, a 3–8 word name for this change, so the task list shows what is in progress. New independent work uses tot_prepare_brief then worker_t3_thread_launch.`
      : tool.name === "t3_thread_launch"
        ? `Start an accepted project assignment in one call: pass project (its name) and brief (intendedBehavior, context, acceptanceCriteria); projectId and briefId also work. Omit modelSelection to use the saved project default; pass it only for an explicit user choice, and keep that model on related follow-ups and retries. For a project-specific default, use tot_remember with key project-work.default-model and its projectId. The shared worker model is in Settings → Providers. When the user asks a different provider ("ask Claude to…"), launch a new thread with that provider instead of reusing the current one. Related follow-ups use worker_t3_thread_send; private research and host checks use delegate_task. Pass then for something to do after the change, such as opening a page. New writing assignments normally get an isolated worktree. For an existing PR or branch, resolve its repository and head and pass workspaceStrategy {type:'worktree', baseRef:<branch or commit>, startFromOrigin:<true for origin, false for local>}; publish back to that PR branch only if authorized. To build on a finished writer's unmerged changes, pass {type:'existing_worktree', worktreePath:<its checkout>}. If newer messages concern another request, focus its original owner with tot_requests first. A finished worker does not authorize a merge. For the brief: ${briefingGuidance}`
        : `Project tool. ${tool.description ?? ""}`;
  return { ...(tool.name === "t3_thread_send" ? withoutDeliveryMode(tool) : tool), name: `worker_${tool.name}`, description };
}
