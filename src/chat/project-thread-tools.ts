import type { McpTool } from "../shared/worker-mcp.ts";
import { isRecord } from "../shared/json.ts";

const groups: { name: string; description: string; actions: Record<string, string> }[] = [
  {
    name: "t3_queue",
    description:
      "Manage queued messages in this thread. List or read queued messages, edit their text, cancel, reorder, or promote one to steering. Changes require the queued run ID.",
    actions: {
      list: "t3_queue_list",
      read: "t3_queue_read",
      edit: "t3_queue_edit",
      cancel: "t3_queue_cancel",
      reorder: "t3_queue_reorder",
      promote_to_steer: "t3_queue_promote_to_steer",
    },
  },
  {
    name: "t3_pending_request",
    description:
      "List or read pending questions, or respond with answers. Permission requests use their own approval controls.",
    actions: {
      list: "t3_pending_request_list",
      read: "t3_pending_request_read",
      respond: "t3_pending_request_respond",
    },
  },
  {
    name: "t3_thread_transfer",
    description:
      "Fork this thread, merge its context into a related target thread, or read transfer status. Fork and merge default to the latest stable point.",
    actions: {
      status: "t3_thread_transfers",
      fork: "t3_thread_fork",
      merge_back: "t3_thread_merge_back",
    },
  },
];

// These are alternate spellings of the native project operations. Access to the
// underlying tool is still checked by its original handler on every call.
export const isGroupedProjectTool = (name: string) => groups.some((group) => group.name === name);

export function groupedProjectTools(tools: McpTool[]) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const covered = new Set<string>();
  const grouped: McpTool[] = [];
  for (const group of groups) {
    const entries = Object.entries(group.actions);
    if (byName.has(group.name) || !entries.every(([, name]) => byName.has(name))) continue;
    const properties: Record<string, unknown> = {
      action: { enum: entries.map(([action]) => action) },
      environmentId: {
        type: "string",
        description: "Optional. Must match this project thread’s bound environment.",
      },
    };
    const defs: Record<string, unknown> = {};
    let compatible = true;
    for (const [, name] of entries) {
      const input = byName.get(name)!.inputSchema;
      // Retain the individual tools if advertised reference definitions conflict.
      if (!isRecord(input?.properties)) {
        compatible = false;
        break;
      }
      if (isRecord(input?.$defs)) {
        for (const [key, def] of Object.entries(input.$defs)) {
          if (Object.hasOwn(defs, key) && JSON.stringify(defs[key]) !== JSON.stringify(def))
            compatible = false;
          defs[key] = def;
        }
      }
      for (const [key, value] of Object.entries(input.properties)) {
        properties[key === "sourceThreadId" ? "threadId" : key] = value;
      }
    }
    if (!compatible) continue;
    for (const [, name] of entries) covered.add(name);
    grouped.push({
      name: group.name,
      description: group.description,
      inputSchema: {
        type: "object",
        properties,
        required: ["action"],
        additionalProperties: false,
        ...(Object.keys(defs).length ? { $defs: defs } : {}),
      },
    });
  }
  return {
    tools: [...tools.filter((tool) => !covered.has(tool.name)), ...grouped],
    aliases: new Set(grouped.map((tool) => tool.name)),
  };
}

export function projectThreadCall(
  name: string,
  args: Record<string, unknown>,
  environmentId: string,
) {
  const group = groups.find((group) => group.name === name);
  if (!group) return { name, arguments: args };
  const { action, environmentId: selectedEnvironment, ...input } = args;
  if (selectedEnvironment !== undefined && selectedEnvironment !== environmentId)
    throw new Error("Choose the project thread's bound environment for this call.");
  const actions = group.actions;
  if (Object.hasOwn(input, "sourceThreadId"))
    throw new Error("Use threadId for the source thread.");
  if (typeof action !== "string" || !Object.hasOwn(actions, action))
    throw new Error("Unknown thread tool action.");
  if (name === "t3_thread_transfer" && action !== "status") {
    input.sourcePoint ??= { type: "latest_stable" };
    if (action === "merge_back" && input.threadId !== undefined) {
      input.sourceThreadId = input.threadId;
      delete input.threadId;
    }
  }
  return { name: actions[action]!, arguments: input };
}
