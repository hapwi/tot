import type { McpTool } from "../shared/worker-mcp.ts";
import { totToolName, totToolWording } from "../../backend/packages/shared/src/totToolNames.ts";

export { nativeTotToolName, totToolWording } from "../../backend/packages/shared/src/totToolNames.ts";

function descriptions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(descriptions);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    (key === "description" || key === "title") && typeof item === "string" ? totToolWording(item) : descriptions(item),
  ]));
}

const exposed = new WeakMap<McpTool, McpTool>();

export function exposeTotTools(tools: McpTool[]): McpTool[] {
  // Preserve original codec keys and accepted enum values. Rewrite schemas only once per live definition.
  return tools.map((tool) => {
    const old = exposed.get(tool);
    if (old) return old;
    const annotations = (tool as McpTool & { annotations?: unknown }).annotations;
    const next = {
      ...tool,
      name: totToolName(tool.name),
      ...(tool.description ? { description: totToolWording(tool.description) } : {}),
      ...(annotations ? { annotations: descriptions(annotations) } : {}),
      ...(tool.inputSchema ? { inputSchema: descriptions(tool.inputSchema) as McpTool["inputSchema"] } : {}),
    };
    exposed.set(tool, next);
    return next;
  });
}
