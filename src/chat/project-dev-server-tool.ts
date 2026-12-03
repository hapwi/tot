import type { McpTool } from "../shared/worker-mcp.ts";

export const projectDevServerTool: McpTool = {
  name: "tot_project_dev_server",
  description:
    "Show this project's running app. commands reports the registered checkout's package manager and dev command; start servers with tot_terminal. open shows a verified dev URL from this project's running terminals in the requesting browser.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["commands", "open"] },
      url: { type: "string", description: "For open, the verified development URL including the requested route." },
    },
    required: ["action"],
    additionalProperties: false,
  },
};
