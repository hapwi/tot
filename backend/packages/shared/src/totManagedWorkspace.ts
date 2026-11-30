import { createHash } from "node:crypto";
import { dirname, join } from "node:path";

/** Native delegation and the host independently derive the project's private workspace root. */
export function managedWorkspaceRoot(secretFile: string, projectId: string) {
  return join(dirname(secretFile), "project-workspaces", createHash("sha256").update(projectId).digest("hex"));
}
