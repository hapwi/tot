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
        ? `For an explicit default for all work in one project, save the preference with its projectId. For a default across projects, use the workspace. In both cases use tot_remember with key project-work.default-model, value “Use <catalog model ID> for project work”. For a default limited to a kind of work such as UI, save a separate project preference describing that condition instead. Keep one-off choices on the assignment. Omit modelSelection to use the saved project default or GPT-6.2 Sol when available. Pass it only for an explicit user choice. Start an accepted project assignment in one call: pass project (its name) and brief (intendedBehavior, context, acceptanceCriteria). No project lookup or separate tot_prepare_brief needed; projectId and briefId still work. If newer messages concern another request, select the original pending owner with tot_requests read then focus at its current revision before launching. Keep the user’s chosen model on related follow-ups and queued retries. A busy checkout can wait for that model. Related follow-ups use worker_t3_thread_send; private research/host checks use delegate_task. If the user wants something done after the change (open the page, run a command), pass it as then; Tot gives it back to you with the result. A task can have several threads at once, on any providers: when the user asks a different provider ("ask Claude to…"), launch a new thread with that provider's modelSelection instead of stopping or reusing the current thread. New writing assignments normally get an isolated worktree. A new request against an existing PR or branch gets its own assignment, even when no earlier task owns that PR. Resolve the PR's repository and head first. Pass workspaceStrategy {type:'worktree', baseRef:<verified branch>, startFromOrigin:true} for a branch on this project's origin, or startFromOrigin:false for a local branch or pinned commit. Use a fresh worktree branch and publish back to the requested PR branch only if authorized. To review or build on a finished writer's unmerged changes in a new thread, pass workspaceStrategy {type:'existing_worktree', worktreePath:<that worker's checkout>}; Tot verifies it is this project's worktree, keeps its branch and changes, and queues this launch if its writer is busy. For independent changes based on the same local preview, pass workspaceStrategy {type:'worktree', branch, baseRef:<exact local commit SHA>, startFromOrigin:false} when the commit contains the needed source. Use one owner to integrate checked changes into the checkout serving the preview. Read-only work can inspect uncommitted changes alongside a writer. A finished worker does not authorize a merge. For the brief: ${briefingGuidance}`
        : `Project tool. ${tool.description ?? ""}`;
  return { ...(tool.name === "t3_thread_send" ? withoutDeliveryMode(tool) : tool), name: `worker_${tool.name}`, description };
}
