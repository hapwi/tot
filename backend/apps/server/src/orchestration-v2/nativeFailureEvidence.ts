import { NATIVE_FAILURE_EVIDENCE_LIMIT, nativeFailureToolNames } from "@t3tools/contracts";
import type {
  NativeFailureEvidence,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  RunId,
} from "@t3tools/contracts";

type Attempt = NativeFailureEvidence["items"][number];

export function projectNativeFailureEvidence(
  runId: RunId,
  items: readonly OrchestrationV2TurnItem[],
  requests: readonly OrchestrationV2RuntimeRequest[],
): NativeFailureEvidence | undefined {
  const declined = new Set(requests.filter((request) =>
    request.status === "resolved" && request.decision === "decline").map((request) => request.id));
  const attempts = items.filter((item) => item.runId === runId)
    .toSorted((a, b) => a.ordinal - b.ordinal || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1))
    .flatMap((item): Attempt[] => {
      const itemId = item.id;
      switch (item.type) {
        case "command_execution":
          return item.status === "failed" || (item.status === "completed" && typeof item.exitCode === "number" && item.exitCode !== 0)
            ? [{ itemId, kind: "command", exitCode: item.exitCode ?? null }] : [];
        case "dynamic_tool": {
          if (item.status !== "failed") return [];
          const tool = nativeFailureToolNames.find((name) => name === item.toolName);
          return [{ itemId, kind: "tool", ...(tool ? { tool } : {}) }];
        }
        case "approval_request":
          return declined.has(item.requestId)
            ? [{ itemId, kind: "approval-declined", requestId: item.requestId }] : [];
        case "error":
          if (item.retry && item.status === "completed")
            return [{ itemId, kind: "provider", status: "retry-recovered" }];
          return item.status === "failed" ? [{ itemId, kind: "provider", status: "failed" }] : [];
        default:
          return [];
      }
    });
  return attempts.length
    ? { runId, total: attempts.length, items: attempts.slice(-NATIVE_FAILURE_EVIDENCE_LIMIT) }
    : undefined;
}

export function nativeFailureWakeDetail(evidence: NativeFailureEvidence): string {
  const observed = evidence.items.map((item) => {
    switch (item.kind) {
      case "command": return item.exitCode === null ? "command marked failed" : `command exit ${item.exitCode}`;
      case "tool": return item.tool ? `${item.tool} marked failed` : "tool marked failed";
      case "approval-declined": return "approval declined";
      case "provider": return item.status === "retry-recovered" ? "provider retry recovered" : "provider error";
    }
  });
  const count = evidence.total > evidence.items.length
    ? `Latest ${evidence.items.length} of ${evidence.total}. ` : "";
  const labels = new Map<string, number>();
  for (const observation of observed) labels.set(observation, (labels.get(observation) ?? 0) + 1);
  const summary = [...labels].map(([label, times]) => times === 1 ? label : `${label} (${times} items)`);
  return `${count}${summary.join(", ")}. Use task_status for the exact run and activity items. A failed attempt alone does not mean the request is blocked.`;
}
