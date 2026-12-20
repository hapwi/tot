import type { T3ChatCoordinator } from "./coordinator.ts";
import { compatibleUsage, summarizeUsage, usageWindow, type UsageSummary } from "../shared/usage.ts";

export function sidebarUsage(summary: UsageSummary) {
  if (!compatibleUsage(summary.contractVersion)) throw new Error("Unsupported usage summary.");
  // Trim years of empty history while retaining the full heatmap and calendar gaps.
  const floor = new Date(Date.parse(summary.untilDay + "T12:00:00Z") - 146 * 86400000).toISOString().slice(0, 10);
  const sinceDay = summary.buckets.reduce((day, b) => b && b.day < day ? b.day : day, floor);
  const totals = summarizeUsage({ ...summary, sinceDay });
  const days = totals.periods.map(({ time, tokens }) => ({ day: time, tokens }));
  let streak = 0, best = 0, active = 0;
  for (const { tokens } of days) {
    streak = tokens > 0 ? streak + 1 : 0;
    if (streak) active++;
    best = Math.max(best, streak);
  }
  const first = days.find(day => day.tokens > 0)?.day;
  const ranges = [7, 28, days.length].map(length => {
    const since = days.at(-length)?.day ?? summary.sinceDay;
    const range = length === days.length ? totals : summarizeUsage({
      ...summary, sinceDay: since, buckets: summary.buckets.filter(b => b && b.day >= since),
    });
    const history = length === days.length && first ? days.filter(day => day.day >= first) : days.slice(-length);
    const size = Math.max(1, Math.ceil(history.length / 28));
    const trend = [];
    for (let i = 0; i < history.length; i += size) {
      const group = history.slice(i, i + size);
      trend.push({ day: group[0]!.day, until: group.at(-1)!.day, tokens: group.reduce((sum, d) => sum + d.tokens, 0) });
    }
    return {
      trend,
      tokens: range.tokens,
      models: range.models.slice(0, 4).map(({ provider, model, tokens }) => ({ provider, model, tokens })),
    };
  });
  return {
    refreshing: summary.sources.some(source => source?.refreshing),
    readable: totals.readable || totals.records > 0,
    partial: summary.sources.some(source => source?.status === "partial" || source?.status === "failed"),
    days: days.slice(-147), ranges, streak, best, active, sessions: totals.sessions,
    first,
  };
}

export function sidebarUsageReader(chat: T3ChatCoordinator) {
  let cached: Promise<ReturnType<typeof sidebarUsage>> | undefined;
  let expires = 0;
  return () => {
    if (cached && Date.now() < expires) return cached;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const window = usageWindow(147, timeZone);
    expires = Date.now() + 60_000;
    cached = chat.rpc.request("server.getUsageSummary", { ...window, sinceDay: "1970-01-01" })
      .then(sidebarUsage).then(result => {
        if (result.refreshing) expires = Date.now() + 5_000;
        return result;
      }).catch(error => { cached = undefined; throw error; });
    return cached;
  };
}
