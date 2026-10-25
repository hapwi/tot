import { createHash } from "node:crypto";
import type { Store } from "./store.ts";
import { isRecord } from "./shared/json.ts";

const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
/** Consume supported provider-turn events already read by Tot. Session totals are never added. */
export function recordProviderTurnUsage(
  store: Store,
  binding: { environmentId: string; threadId: string; runId: string },
  input: unknown,
) {
  if (!isRecord(input) || typeof input.id !== "string" || input.id.length > 300) return;
  const usage =
    isRecord(input.turnTokenUsage) && input.turnTokenUsage.usageScope === "main_agent"
      ? input.turnTokenUsage
      : null;
  const record = {
    ...binding,
    turnId: input.id,
    status: usage?.usageStatus === "complete" ? "complete" : "partial",
    inputTokens: count(usage?.inputTokens),
    outputTokens: count(usage?.outputTokens),
    hasSubagents: usage?.hasSubagents === true,
  };
  const key = `run-usage:${createHash("sha256")
    .update(JSON.stringify([binding.environmentId, binding.threadId, input.id]))
    .digest("hex")}`;
  if (JSON.stringify(store.get(key)) !== JSON.stringify(record)) store.set(key, record);
}
