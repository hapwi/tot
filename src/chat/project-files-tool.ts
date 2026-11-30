import type { McpTool } from "../shared/worker-mcp.ts";
import type { Store } from "../store.ts";
import { projectFile, projectFiles } from "../workbench.ts";

export const projectFilesTool: McpTool = {
  name: "tot_project_files",
  description: "Answer questions about your project's registered checkout directly. List a directory (omit path for the root) or read a text file by relative path. Use nextOffset to continue long files.",
  inputSchema: {
    type: "object",
    properties: {
      action: { enum: ["list", "read"] },
      path: { type: "string" },
      offset: { type: "integer", minimum: 0 },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export async function inspectProjectFiles(store: Store, projectId: string, args: Record<string, unknown>) {
  if (args.path !== undefined && typeof args.path !== "string")
    throw new Error("Use a relative project path.");
  const path = args.path ?? "";
  if (args.action === "list") {
    const directory = await projectFiles(store, projectId, path);
    return { path: directory.path, entries: directory.entries, truncated: directory.truncated };
  }
  if (args.action !== "read" || !path) throw new Error("Choose a directory to list or a file to read.");
  const offset = args.offset ?? 0;
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
    throw new Error("Use a nonnegative character offset.");
  const file = await projectFile(store, projectId, path);
  if (file.kind !== "text") throw new Error("Choose a text file.");
  const text = file.text.slice(offset, offset + 12000);
  const end = offset + text.length;
  return { path: file.path, text, nextOffset: end < file.text.length ? end : null, truncated: file.truncated };
}
