import type { Agent } from "./api";
import type { ChangeTarget } from "./workbench";

export type WorkAreaTarget =
  | { kind: "conversation" }
  | { kind: "removeProject"; projectId: string }
  | { kind: "worker"; threadId: string; agent: Agent; environmentId?: string }
  | { kind: "assignment" | "coordinator"; workId: string }
  | {
      kind: "project";
      projectId: string;
      view: "files" | "changes";
      workspace: ChangeTarget;
      scope: "branch" | "working-tree";
    }
  | { kind: "changelog"; projectId: string; workspace: ChangeTarget }
  | { kind: "file"; projectId: string; path: string; workspace: ChangeTarget }
  | { kind: "preview"; projectId: string; url: string };
export type WorkAreaAction = {
  requestId: string;
  target: WorkAreaTarget;
  environmentId: string;
  expiresAt: number;
  status: string;
};
