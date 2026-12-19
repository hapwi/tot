import { createHash } from "node:crypto";
import { InterruptedRpc } from "../t3.ts";
import { isRecord } from "../shared/json.ts";
import type { McpResult } from "../shared/worker-mcp.ts";

export const nativeTimeout = (args: Record<string, unknown>, tool?: string) =>
  tool === "delegate_task" && args.mode === "wait" && args.timeoutMs === undefined ? 610_000 :
  tool === "request_secret" && args.timeoutMs === undefined ? 310_000 :
  tool === "device_open" || tool === "device_list" ? 240_000 :
  typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs) && args.timeoutMs >= 0
    ? Math.max(60000, Math.min(args.timeoutMs, 3600000) + 10000)
    : 60000;

export function checkDelegateTarget(args: Record<string, unknown>) {
  // Some MCP clients skip input schema validation. An ignored location would execute
  // against the current checkout, even though the caller asked for another one.
  const target = args.target;
  if (args.projectId !== undefined || args.environmentId !== undefined ||
      (isRecord(target) && (target.projectId !== undefined || target.environmentId !== undefined)))
    throw new Error("A native delegate runs in its parent's project on this host. Use a registered project assignment for another project.");
  if (target !== undefined && (!isRecord(target) ||
      Object.keys(target).some((key) => !["driverKind", "providerInstanceId", "model", "options"].includes(key))))
    throw new Error("Choose a delegate target from orchestrator_capabilities using providerInstanceId, driverKind, model and options.");
}

// Use caller input only. Enriched references and the live model catalog can change
// while an interrupted call is being reconciled. Distinct explicit keys always win.
export function delegateRequestId(owner: string, args: Record<string, unknown>) {
  return createHash("sha256").update(JSON.stringify([owner, args], (_, value) =>
    isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value,
  )).digest("hex").slice(0, 40);
}

type Verify = () => void | Promise<void>;

// Only for native operations with a stable request key or an idempotent target.
export async function replayInterrupted(send: () => Promise<McpResult>, verify: Verify) {
  try {
    return await send();
  } catch (error) {
    if (!(error instanceof InterruptedRpc)) throw error;
    await verify();
    return send();
  }
}

export function nativeReceipt(result: McpResult) {
  let receipt: unknown = result.structuredContent;
  if (receipt === undefined) {
    const text = result.content?.find((item) => item.type === "text")?.text;
    if (text) {
      try { receipt = JSON.parse(text); } catch {}
    }
  }
  return isRecord(receipt) ? receipt : undefined;
}

const present = (id: unknown) => typeof id === "string" && !!id.trim();

export async function confirmedDelegate(send: () => Promise<McpResult>, verify: Verify): Promise<McpResult> {
  const result = await replayInterrupted(send, verify);
  if (result.isError) return result;
  const receipt = nativeReceipt(result);
  if (!receipt || !present(receipt.taskId) || !present(receipt.childThreadId))
    throw new Error("Delegate acceptance is unconfirmed. Check the original request and retry only with the same arguments and clientRequestId.");
  return { ...result, structuredContent: receipt };
}

export async function confirmedThreadSend(
  send: () => Promise<McpResult>, verify: Verify, threadId: unknown, allowNote = false,
): Promise<McpResult> {
  const result = await replayInterrupted(send, verify);
  if (result.isError) return result;
  const receipt = nativeReceipt(result);
  if (!receipt || !present(threadId) || receipt.threadId !== threadId || !present(receipt.messageId) ||
      (receipt.delivery === "recorded"
        ? !allowNote || receipt.status !== "recorded" || receipt.runId !== null || !present(receipt.taskId)
        : !present(receipt.runId) || !present(receipt.status) || receipt.status === "recorded" ||
          !["started", "steered", "queued", "restarted"].some(delivery => receipt.delivery === delivery)))
    throw new Error("Native worker send acceptance is unconfirmed. Read the exact worker before retrying.");
  return { ...result, structuredContent: receipt };
}
