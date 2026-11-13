import { createHash } from "node:crypto";
import type { T3ChatCoordinator } from "./chat/coordinator.ts";
import type { ChatCommand, ChatProjection } from "./chat/contracts.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const approvalKinds = new Set([
  "command",
  "file-read",
  "file-change",
  "mcp-elicitation",
  "permission",
]);
const once = new Set(["accept", "decline", "cancel"]);
const bounded = (value: string, bytes: number) =>
  Buffer.byteLength(value) <= bytes
    ? value
    : Buffer.from(value)
        .subarray(0, bytes - 3)
        .toString("utf8");
export type HostApproval = {
  requestId: string;
  kind: string;
  status: string;
  runId: string | null;
  prompt: string;
  appName: string | null;
  decisions: string[];
  warnings: string[];
  schemaHash: string;
  respondable: boolean;
  reason: string | null;
};
type ApprovalItem = Extract<ChatProjection["turnItems"][number], { type: "approval_request" }>;
function requestView(projection: ChatProjection, requestId: string): HostApproval {
  // Public runtime request rows are scoped by their projection; they do not carry threadId.
  const request = projection.runtimeRequests.find((request) => request.id === requestId);
  if (!request) throw new Error("That runtime request was not found on this exact thread.");
  const item = projection.turnItems.find(
    (item) =>
      item.type === "approval_request" &&
      item.requestId === requestId &&
      item.threadId === projection.thread.id,
  );
  const approval = item?.type === "approval_request" ? (item as ApprovalItem) : null;
  const prompt = approval?.prompt ?? approval?.title ?? "";
  const warnings = (approval?.options ?? [])
    .filter((option) => once.has(option.decision))
    .flatMap((option) => (option.warning ? [option.warning] : []));
  const decisions = [
    ...new Set(
      approval?.options?.length
        ? approval.options
            .filter((option) => once.has(option.decision))
            .map((option) => option.decision)
        : ["accept", "decline", "cancel"],
    ),
  ];
  const runId = approval?.runId ?? null;
  const active =
    runId &&
    projection.runs.some(
      (run) =>
        run.id === runId && ["preparing", "starting", "running", "waiting"].includes(run.status),
    );
  const complete =
    Boolean(prompt.trim()) &&
    Buffer.byteLength(prompt) <= 12000 &&
    (!approval?.appName || Buffer.byteLength(approval.appName) <= 200) &&
    warnings.every((warning) => Buffer.byteLength(warning) <= 2000) &&
    warnings.reduce((size, warning) => size + Buffer.byteLength(warning), 0) <= 4000;
  const reason =
    request.status !== "pending"
      ? "This request is no longer pending."
      : request.kind === "auth_refresh"
        ? "Sign in using the provider account controls on the owning Tot host. Login secrets stay user-only."
        : !approvalKinds.has(request.kind) || !approval
          ? "Use the ordinary question tools or the native Tot request controls for this request kind."
          : request.responseCapability.type !== "live"
            ? "This request no longer has a live provider response channel. It was not resumed."
            : !active
              ? "The request's original run is no longer active. It was not resumed."
              : !complete
                ? "The full approval prompt is unavailable or exceeds the supported bound. Review it in the owning Tot host."
                : null;
  return {
    requestId,
    kind: request.kind,
    status: request.status,
    runId,
    prompt: approvalKinds.has(request.kind) ? bounded(prompt, 12000) : "",
    appName: approval?.appName ? bounded(approval.appName, 200) : null,
    decisions,
    warnings: (complete ? warnings : warnings.slice(0, 3)).map((warning) => bounded(warning, 2000)),
    schemaHash: hash([request, approval]),
    respondable: reason === null,
    reason,
  };
}
export async function hostRequests(
  chat: T3ChatCoordinator,
  threadId: string,
  requestId: string | undefined,
  cursor: number,
  assertCurrent: () => void,
) {
  const projection = await chat.rpc.request("orchestration.getThreadProjection", { threadId });
  assertCurrent();
  if (projection.thread.id !== threadId) throw new Error("The Tot request thread changed.");
  if (requestId !== undefined) return requestView(projection, requestId);
  const pending = projection.runtimeRequests.filter((request) => request.status === "pending");
  return {
    requests: pending.slice(cursor, cursor + 20).map((request) => ({
      requestId: request.id,
      kind: request.kind,
      status: request.status,
      responseType: request.responseCapability.type,
      createdAt: request.createdAt,
    })),
    nextCursor: cursor + 20 < pending.length ? cursor + 20 : null,
  };
}
export function approvalCommand(
  threadId: string,
  request: HostApproval,
  decision: unknown,
  schemaHash: unknown,
  commandId: string,
): ChatCommand {
  if (!request.respondable)
    throw new Error(request.reason ?? "This request cannot be answered here.");
  if (schemaHash !== request.schemaHash)
    throw new Error("The approval request changed. Read its current prompt before responding.");
  if (typeof decision !== "string" || !once.has(decision) || !request.decisions.includes(decision))
    throw new Error(
      "Choose an offered one-time decision. Session-wide and permanent grants are unavailable here.",
    );
  return {
    type: "runtime-request.respond",
    commandId,
    threadId,
    requestId: request.requestId,
    decision: decision as "accept" | "decline" | "cancel",
  };
}
