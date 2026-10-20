import type { T3ToolInput, T3ToolOutput } from "./t3-contracts.ts";
import type { TotToolArguments } from "./tool-contracts.ts";
export type RouteInput = TotToolArguments["tot_route"] & {
  workId: string;
  coordinatorRunId: string;
  sourceWorkId?: string;
  environmentId?: string;
  manualContinuation?: { runId: string; itemId: string } | null;
};
export type RouteAcceptance =
  | T3ToolOutput<"t3_thread_launch">
  | T3ToolOutput<"t3_thread_send">
  | {
      threadId: string;
      runId: string | null;
      projectId: string;
      status: string;
      delivery: "observed-user-continuation";
    };
export interface RouteReceipt {
  fingerprint: string;
  decision?: string;
  intent: RouteInput["intent"];
  projectId: string;
  assignmentWorkId: string;
  threadId?: string;
  environmentId?: string;
  source?: Record<string, unknown>;
  workspaceStrategy?: T3ToolInput<"t3_thread_launch">["workspaceStrategy"] | null;
  coordination?: RouteInput["coordination"] | null;
  phase: string;
  createdAt: string;
  accepted?: RouteAcceptance;
  error?: string;
  rpcCode?: unknown;
  observedAt?: string;
  rejectionEvidence?: {
    threadId: string;
    itemId: string;
    runId?: string | null;
    projectId: string;
    observedAt: string;
  };
}
export interface ContinuationLink {
  from: string;
  to: string;
  itemId: string;
  routingReceipt?: string;
  providerInstanceId?: string;
}
