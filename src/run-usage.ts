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
  const saved = store.get<Record<string, unknown>>(key as never);
  // The first sighting dates the turn; later updates of the same turn keep that date.
  const recordedAt =
    typeof saved?.recordedAt === "string" ? saved.recordedAt : new Date().toISOString();
  const { recordedAt: _previous, ...previous } = saved ?? {};
  if (JSON.stringify(previous) !== JSON.stringify(record) || !saved?.recordedAt)
    store.set(key as never, { ...record, recordedAt } as never);
}

type Totals = { turns: number; inputTokens: number; outputTokens: number; incompleteTurns: number };
const empty = (): Totals => ({ turns: 0, inputTokens: 0, outputTokens: 0, incompleteTurns: 0 });

/**
 * Token use Tot has observed, for "how much have we used?" in chat. Tot's own conversation and its
 * project workers are counted apart. Turns saved before dates were recorded count in allTime only.
 */
export function usageSummary(store: Store, now = Date.now()) {
  const chatThreads = new Set(
    store.db
      .prepare("SELECT value FROM settings WHERE key GLOB 'chat-session:*'")
      .all()
      .flatMap((row) => {
        try {
          const session: unknown = JSON.parse(String(row.value));
          return isRecord(session) && typeof session.threadId === "string"
            ? [session.threadId]
            : [];
        } catch {
          return [];
        }
      }),
  );
  const windows = { last24Hours: 24 * 3600e3, last7Days: 7 * 24 * 3600e3 } as const;
  const summary = Object.fromEntries(
    [...Object.keys(windows), "allTime"].map((name) => [name, { tot: empty(), workers: empty() }]),
  ) as Record<keyof typeof windows | "allTime", { tot: Totals; workers: Totals }>;
  let undated = 0;
  for (const row of store.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'run-usage:*'")
    .all()) {
    let usage: unknown;
    try {
      usage = JSON.parse(String(row.value));
    } catch {
      continue;
    }
    if (!isRecord(usage)) continue;
    const at = typeof usage.recordedAt === "string" ? Date.parse(usage.recordedAt) : NaN;
    if (Number.isNaN(at)) undated++;
    const lane = chatThreads.has(String(usage.threadId)) ? "tot" : "workers";
    for (const [name, span] of [...Object.entries(windows), ["allTime", Infinity] as const]) {
      if (span !== Infinity && !(now - at <= span)) continue;
      const totals = summary[name as keyof typeof summary][lane];
      totals.turns++;
      totals.inputTokens += count(usage.inputTokens) ?? 0;
      totals.outputTokens += count(usage.outputTokens) ?? 0;
      if (usage.status !== "complete" || count(usage.inputTokens) === null)
        totals.incompleteTurns++;
    }
  }
  return {
    ...summary,
    undatedTurns: undated,
    note: "Tokens from provider turn events Tot observed: Tot's own conversation and its project workers. Not a bill or cost estimate. Incomplete turns reported partial or no counts. Undated turns predate usage dates and count only in allTime.",
  };
}
