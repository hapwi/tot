// Presentation semantics follow T3 Code's usageMerge/usageFormat (MIT, backend/LICENSE).
import type { ChatMethods } from "./chat-contracts.ts";
export const compatibleUsage = (version: UsageSummary["contractVersion"]) =>
  typeof version === "number" && Number.isInteger(version) && version >= 4 && version <= 6;
export type UsageSummary = ChatMethods["server.getUsageSummary"]["output"];
export type UsageBucket = NonNullable<UsageSummary["buckets"][number]>;
export type UsageProvider = ChatMethods["server.getConfig"]["output"]["providers"][number];
export type UsageWindow = ChatMethods["server.getUsageSummary"]["input"];
export const usageTokens = (b: UsageBucket) =>
  b.totals.uncachedInputTokens +
  b.totals.cachedInputTokens +
  b.totals.cacheCreationTokens +
  b.totals.outputTokens;
export const usageUsd = (value: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(value);
export const usageCount = (value: number) =>
  new Intl.NumberFormat("en-US", {
    notation: value >= 10000 ? "compact" : "standard",
    maximumFractionDigits: 1,
  }).format(value);
const dayIn = (time: number, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(time);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
};
export function usageWindow(days: number, timeZone: string, now = Date.now()): UsageWindow {
  const untilDay = dayIn(now, timeZone);
  if (days === 1)
    return {
      sinceDay: dayIn(now - 86400000, timeZone),
      untilDay,
      timeZone,
      resolution: "hour",
      sinceTime: new Date(now - 86400000).toISOString(),
      untilTime: new Date(now).toISOString(),
    };
  const sinceDay = new Date(Date.parse(`${untilDay}T12:00:00Z`) - (days - 1) * 86400000)
    .toISOString()
    .slice(0, 10);
  return { sinceDay, untilDay, timeZone, resolution: "day" };
}
// A non-finite wire amount cannot establish a dollar total, even when other buckets are priced.
function addAmount(total: number | null, amount: UsageBucket["costUsd"]): number | null {
  return total !== null && typeof amount === "number" && Number.isFinite(amount)
    ? total + amount
    : null;
}

export function summarizeUsage(summary: UsageSummary, provider = "all") {
  const buckets = summary.buckets.filter(
    (b): b is UsageBucket => b !== null && (provider === "all" || b.provider === provider),
  );
  const models = new Map<
    string,
    {
      provider: string;
      model: string;
      tokens: number;
      cost: number | null;
      records: number;
      unpriced: number;
      input: number;
      cacheRead: number;
      cacheWrite: number;
      output: number;
      reasoning: number;
      savings: number | null;
    }
  >();
  const periods = new Map<
    string,
    { time: string; cost: number | null; tokens: number; providers: Record<string, number> }
  >();
  let cost: number | null = 0,
    tokens = 0,
    records = 0,
    unpriced = 0,
    savings: number | null = 0;
  for (const b of buckets) {
    const count = usageTokens(b);
    records += b.records;
    tokens += count;
    cost = addAmount(cost, b.costUsd);
    unpriced += b.unpricedRecords;
    savings = addAmount(savings, b.cacheSavingsUsd);
    const key = `${b.provider}:${b.model}`;
    const m = models.get(key) ?? {
      provider: b.provider,
      model: b.model,
      tokens: 0,
      cost: 0,
      records: 0,
      unpriced: 0,
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
      reasoning: 0,
      savings: 0,
    };
    m.tokens += count;
    m.cost = addAmount(m.cost, b.costUsd);
    m.records += b.records;
    m.unpriced += b.unpricedRecords;
    m.input += b.totals.uncachedInputTokens;
    m.cacheRead += b.totals.cachedInputTokens;
    m.cacheWrite += b.totals.cacheCreationTokens;
    m.output += b.totals.outputTokens;
    m.reasoning += b.totals.reasoningTokens;
    m.savings = addAmount(m.savings, b.cacheSavingsUsd);
    models.set(key, m);
    const time = b.hourStart ?? b.day;
    const p = periods.get(time) ?? { time, cost: 0, tokens: 0, providers: {} };
    p.cost = addAmount(p.cost, b.costUsd);
    p.tokens += count;
    p.providers[b.provider] = (p.providers[b.provider] ?? 0) + count;
    periods.set(time, p);
  }
  // Calendar gaps keep their space on the chart; missing days are not collapsed together.
  if (!buckets.some((b) => b.hourStart)) {
    const start = Date.parse(`${summary.sinceDay}T12:00:00Z`);
    const end = Date.parse(`${summary.untilDay}T12:00:00Z`);
    for (let time = start, count = 0; time <= end && count < 3660; time += 86400000, count++) {
      const day = new Date(time).toISOString().slice(0, 10);
      if (!periods.has(day)) periods.set(day, { time: day, cost: 0, tokens: 0, providers: {} });
    }
  }
  const sources = summary.sources.filter(
    (s): s is NonNullable<typeof s> =>
      s !== null && (provider === "all" || s.fingerprint.provider === provider),
  );
  return {
    cost,
    readable: sources.some((source) => source.status === "ok" || source.status === "partial"),
    tokens,
    records,
    unpriced,
    savings,
    sessions: sources.reduce((n, s) => n + s.distinctSessions, 0),
    models: [...models.values()].sort((a, b) => b.tokens - a.tokens),
    periods: [...periods.values()].sort((a, b) => a.time.localeCompare(b.time)),
    sources,
  };
}
export function usageLimits(
  providers: readonly UsageProvider[],
  sources: ChatMethods["server.getConfig"]["output"]["usageLimitSources"] = [],
) {
  type Credit = ChatMethods["provider.consumeResetCredit"]["input"];
  const entries: {
    instanceId: string;
    provider: string;
    label: string;
    limits: NonNullable<UsageProvider>["usageLimits"] | null;
    resetCreditInput?: Credit;
  }[] = providers
    .filter((p): p is NonNullable<UsageProvider> => !!p?.enabled)
    .map((p) => ({
      instanceId: p.instanceId,
      provider: p.driver,
      label: p.displayName ?? p.instanceId,
      limits: p.usageLimits ?? null,
      resetCreditInput: { instanceId: p.instanceId },
    }));
  for (const source of sources ?? []) {
    for (const account of source?.accounts ?? []) {
      if (!source || !account) continue;
      entries.push({
        instanceId: `${source.id}:${account.id}`,
        provider: account.driver,
        label: `${source.label}: ${account.email ?? account.id}${account.plan ? ` (${account.plan})` : ""}`,
        limits: account.usageLimits,
        ...(account.usageLimits.resetCredits?.nextCreditId
          ? {
              resetCreditInput: {
                sourceId: source.id,
                accountId: account.id,
                creditId: account.usageLimits.resetCredits.nextCreditId,
              },
            }
          : {}),
      });
    }
  }
  return entries;
}
type UsageConfig = Pick<
  ChatMethods["server.getConfig"]["output"],
  "providers" | "usageLimitSources"
>;
/**
 * The fields the Usage view pools and labels, captured once so a chat visual keeps showing the
 * limits as they were read rather than the host's later state.
 */
export function limitsVisual(config: UsageConfig, drivers: ReadonlySet<string> | null = null) {
  const wanted = (driver: string) => !drivers || drivers.has(driver.toLowerCase());
  return {
    kind: "usage-limits" as const,
    readAt: new Date().toISOString(),
    ...(drivers ? { drivers: [...drivers] } : {}),
    providers: config.providers.flatMap((provider) =>
      provider?.enabled && wanted(provider.driver)
        ? [
            {
              instanceId: provider.instanceId,
              driver: provider.driver,
              displayName: provider.displayName ?? null,
              enabled: provider.enabled,
              installed: provider.installed,
              availability: provider.availability ?? null,
              accentColor: provider.accentColor ?? null,
              auth: {
                status: provider.auth?.status ?? "unknown",
                email: provider.auth?.email ?? null,
                workspaceId: provider.auth?.workspaceId ?? null,
                label: provider.auth?.label ?? null,
              },
              usageLimits: provider.usageLimits ?? null,
            },
          ]
        : [],
    ),
    sources: (config.usageLimitSources ?? []).flatMap((source) => {
      if (!source) return [];
      const accounts = source.accounts.filter((account) => account && wanted(account.driver));
      // A named-provider visual keeps a source only for its matching accounts or its own error.
      if (drivers && accounts.length === 0) return [];
      return [
        {
          id: source.id,
          label: source.label,
          ...(source.error ? { error: source.error } : {}),
          accounts: accounts.map((account) => ({
            id: account!.id,
            driver: account!.driver,
            email: account!.email ?? null,
            plan: account!.plan ?? null,
            workspaceId: account!.workspaceId ?? null,
            usageLimits: account!.usageLimits,
          })),
        },
      ];
    }),
  };
}
export type LimitsVisual = ReturnType<typeof limitsVisual>;
