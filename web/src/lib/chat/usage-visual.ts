import {
  collectExternalUsageLinks,
  collectLimitAccounts,
  collectLimitNotices,
  usageSnapshotAt,
  collectLimitPools,
  resetMillis,
  type LimitsSnapshot,
} from "../../../../src/shared/usage-limits.ts";

const USAGE_TOOL = /(?:^|[_.:/-])tot_usage$/;

/** Only a usage read the user asked to see becomes a visual; planning checks stay quiet. */
export function isUsageVisualItem(item: {
  type: string;
  toolName?: string | null;
  status?: string;
  input?: unknown;
}) {
  return (
    item.type === "dynamic_tool" &&
    USAGE_TOOL.test(item.toolName ?? "") &&
    item.status === "completed" &&
    !!item.input &&
    typeof item.input === "object" &&
    (item.input as { show?: unknown }).show === true
  );
}

export interface UsageVisualSnapshot {
  readonly readAt: string;
  readonly drivers: readonly string[] | null;
  readonly snapshot: LimitsSnapshot;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function readVisual(value: unknown): UsageVisualSnapshot | undefined {
  if (!isObject(value) || value.kind !== "usage-limits") return;
  if (typeof value.readAt !== "string" || !Number.isFinite(Date.parse(value.readAt))) return;
  if (!Array.isArray(value.providers) || !Array.isArray(value.sources)) return;
  const providers = value.providers.filter(
    (provider) =>
      isObject(provider) &&
      typeof provider.instanceId === "string" &&
      typeof provider.driver === "string" &&
      isObject(provider.auth),
  );
  const sources = value.sources.filter(
    (source) =>
      isObject(source) &&
      typeof source.id === "string" &&
      typeof source.label === "string" &&
      Array.isArray(source.accounts),
  );
  const drivers = Array.isArray(value.drivers)
    ? value.drivers.filter((driver): driver is string => typeof driver === "string")
    : null;
  return {
    readAt: value.readAt,
    drivers,
    // The shared pooling reads only the fields the host captured; parseLimits guards the windows.
    snapshot: { providers, sources } as unknown as LimitsSnapshot,
  };
}

/** Find the captured limits snapshot in a tot_usage result, whichever envelope the provider kept. */
export function usageVisualSnapshot(value: unknown, depth = 0): UsageVisualSnapshot | undefined {
  if (depth > 4) return;
  if (typeof value === "string") {
    try {
      return usageVisualSnapshot(JSON.parse(value), depth + 1);
    } catch {
      return;
    }
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 20)) {
      const found = usageVisualSnapshot(item, depth + 1);
      if (found) return found;
    }
    return;
  }
  if (!isObject(value)) return;
  return (
    readVisual(value.visual) ??
    usageVisualSnapshot(value.structuredContent, depth + 1) ??
    usageVisualSnapshot(value.content, depth + 1) ??
    (typeof value.text === "string" ? usageVisualSnapshot(value.text, depth + 1) : undefined)
  );
}

/** Older than this, a snapshot is history: say so and point to the live view. */
const SNAPSHOT_AGE_MS = 10 * 60_000;

/** Present the limits exactly as one tot_usage read captured them, never the host's later state. */
export function usageVisualView(visual: UsageVisualSnapshot, now: number) {
  const readAt = Date.parse(visual.readAt);
  const current = usageSnapshotAt(visual.snapshot, readAt);
  const accounts = collectLimitAccounts(current);
  const notices = collectLimitNotices(current);
  const pools = collectLimitPools(accounts, readAt);
  const links = collectExternalUsageLinks(visual.snapshot);
  let firstReset = Infinity;
  for (const account of accounts) {
    for (const window of account.limits.windows) {
      const reset = resetMillis(window);
      if (reset !== null && reset > readAt) firstReset = Math.min(firstReset, reset);
    }
  }
  const ageAt = readAt + SNAPSHOT_AGE_MS;
  const resetSince = firstReset <= now;
  const nextLabelChange = Math.min(
    ageAt > now ? ageAt : Infinity,
    firstReset > now ? firstReset : Infinity,
  );
  return {
    readAt,
    pools,
    notices,
    links,
    historical: now >= ageAt || resetSince,
    nextLabelChange,
    resetSince,
    empty: pools.length === 0 && notices.length === 0 && links.length === 0,
  };
}
