import type { PeerHandoffSelection, PeerHandoffProof } from "./routing.ts";
import type { WorkflowPin, WorkSource } from "./settings.ts";
import type { T3 } from "../t3.ts";
import type { FocusedScope } from "../autonomous-coordination.ts";
import type { WorkspaceBinding } from "../autonomous-coordination.ts";
import type { TaskContract } from "../task-contract.ts";
export type McpResult = Awaited<ReturnType<T3["rpc"]>>;
export type McpTool = NonNullable<McpResult["tools"]>[number];
export interface DeveloperBrief {
  /** Accepted task scope at preparation; legacy/local briefs may omit this stamp. */
  scopeBasis?: string;
  contract?: TaskContract;
  peerHandoff?: PeerHandoffSelection;
  sourceWorkId: string;
  source?: WorkSource | null;
  assignmentWorkId: string;
  projectId?: string;
  environmentId?: string;
  coordination: FocusedScope | null;
  targetVersion?: string;
  content: string;
  reporting?: string;
  runId: string;
  feedbackIds: string[];
  message: string;
  fingerprint: string;
}
export interface NativeMcpAcceptance {
  [key: string]: unknown;
  threadId: string;
  runId?: string | null;
  projectId?: string;
  status?: string;
  modelSelection?: { instanceId: string; model: string | null; [key: string]: unknown };
}
export interface NativeMcpReceipt {
  /** Native execution retains these IDs even when its response is lost. */
  native?: { commandId: string; messageId: string; fingerprint: string };
  resumeRunId?: string;
  replacesRunId?: string | null;
  contract?: TaskContract;
  peerHandoff?: PeerHandoffProof;
  phase: string;
  environmentId: string;
  source: unknown;
  tool: string;
  assignmentWorkId: string;
  threadId?: string;
  projectId?: string;
  workspaceStrategy: WorkspaceBinding | null;
  coordination: FocusedScope | null;
  workflow?: WorkflowPin;
  brief: DeveloperBrief | null;
  createdAt: string;
  accepted?: NativeMcpAcceptance;
  result?: McpResult;
}
