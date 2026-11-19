// Subscription-limit pooling adapted from T3 Code's packages/shared/src/usageLimits.ts
// (MIT, backend/LICENSE), narrowed to one Tot host and its usage-limit sources.
import type { ChatMethods } from "./chat-contracts.ts";

type Config = ChatMethods["server.getConfig"]["output"];
type RawProvider = NonNullable<Config["providers"][number]>;
type RawSource = NonNullable<NonNullable<Config["usageLimitSources"]>[number]>;
type RawLimits = NonNullable<RawProvider["usageLimits"]>;
export type ResetCreditInput = ChatMethods["provider.consumeResetCredit"]["input"];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type WindowKind = "session" | "weekly" | "monthly" | "other";

export interface LimitWindow {
  readonly id: string;
  readonly kind: WindowKind;
  readonly label: string;
  readonly usedPercent: number;
  readonly resetsAt?: string;
  readonly windowDurationMins?: number;
}

export interface Limits {
  readonly checkedAt: string;
  readonly awaitingPostResetReading?: readonly string[];
  readonly windows: readonly LimitWindow[];
  readonly credentialFingerprint?: string;
  readonly resetCredits?: {
    readonly availableCount: number;
    readonly nextExpiresAt?: string;
    readonly nextCreditId?: string;
  };
  readonly externalUsage?: { readonly label: string; readonly url: string };
  readonly unavailable?: {
    readonly reason: "unsupported" | "probeFailed";
    readonly message?: string;
  };
}

/** The wire format admits nulls and non-finite numbers; the view only sees finite, typed limits. */
export function parseLimits(raw: RawLimits | null | undefined): Limits | undefined {
  if (!raw || typeof raw.checkedAt !== "string") return undefined;
  const windows = (raw.windows ?? []).flatMap((window): LimitWindow[] => {
    if (!window || typeof window.usedPercent !== "number" || !Number.isFinite(window.usedPercent))
      return [];
    return [
      {
        id: window.id,
        kind: window.kind,
        label: window.label,
        usedPercent: Math.max(0, Math.min(100, window.usedPercent)),
        ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}),
        ...(typeof window.windowDurationMins === "number"
          ? { windowDurationMins: window.windowDurationMins }
          : {}),
      },
    ];
  });
  const credits = raw.resetCredits;
  return {
    checkedAt: raw.checkedAt,
    ...(Array.isArray(raw.awaitingPostResetReading)
      ? {
          awaitingPostResetReading: raw.awaitingPostResetReading.filter(
            (label): label is string => typeof label === "string",
          ),
        }
      : {}),
    windows,
    ...(raw.credentialFingerprint ? { credentialFingerprint: raw.credentialFingerprint } : {}),
    ...(credits
      ? {
          resetCredits: {
            availableCount: credits.availableCount,
            ...(credits.nextExpiresAt ? { nextExpiresAt: credits.nextExpiresAt } : {}),
            ...(credits.nextCreditId ? { nextCreditId: credits.nextCreditId } : {}),
          },
        }
      : {}),
    ...(raw.externalUsage
      ? {
          externalUsage: {
            label: raw.externalUsage.label,
            url: raw.externalUsage.url,
          },
        }
      : {}),
    ...(raw.unavailable
      ? {
          unavailable: {
            reason: raw.unavailable.reason,
            ...(raw.unavailable.message ? { message: raw.unavailable.message } : {}),
          },
        }
      : {}),
  };
}

export interface LimitsSnapshot {
  readonly providers: readonly RawProvider[];
  readonly sources: readonly RawSource[];
}

export function limitsSnapshot(
  providers: Config["providers"] | undefined,
  sources: Config["usageLimitSources"] | undefined,
): LimitsSnapshot {
  return {
    providers: (providers ?? []).filter((provider): provider is RawProvider => provider !== null),
    sources: (sources ?? []).filter((source): source is RawSource => source !== null),
  };
}

function providersWithLimits(providers: readonly RawProvider[]) {
  return providers.filter(
    (provider) => provider.enabled && provider.installed && provider.availability !== "unavailable",
  );
}

export interface LimitAccount {
  readonly key: string;
  readonly driver: string;
  readonly displayName: string | null;
  readonly email: string | undefined;
  readonly plan: string | undefined;
  readonly accentColor: string | undefined;
  readonly sourceLabel: string | null;
  readonly redeem: ResetCreditInput | null;
  readonly limits: Limits;
  /** The newest check failed; windows are the last ones reported. */
  readonly stale: boolean;
}

interface AccountReport {
  readonly driver: string;
  readonly email?: string | null | undefined;
  readonly workspaceId?: string | null | undefined;
  readonly credentialFingerprint?: string | undefined;
}

function accountKey(report: AccountReport): string | null {
  const email = report.email?.trim().toLowerCase();
  if (email) return `${report.driver}:${email}`;
  return report.credentialFingerprint
    ? `${report.driver}:credential:${report.credentialFingerprint}`
    : null;
}

// Include every enabled login, even unreadable workspaces.
function accountKeyResolver(reports: Iterable<AccountReport>) {
  const workspaces = new Map<string, Set<string>>();
  for (const report of reports) {
    const key = accountKey(report);
    if (key && report.workspaceId)
      workspaces.set(key, (workspaces.get(key) ?? new Set()).add(report.workspaceId));
  }
  return (report: AccountReport): string | null => {
    const key = accountKey(report);
    if (!key) return null;
    if (report.workspaceId) return `${key}:${report.workspaceId}`;
    const known = workspaces.get(key);
    if (!known) return key;
    return known.size === 1 ? `${key}:${[...known][0]}` : null;
  };
}

const nativeReport = (provider: RawProvider): AccountReport => ({
  driver: provider.driver,
  email: provider.auth.email,
  workspaceId: provider.auth.workspaceId,
  credentialFingerprint: provider.usageLimits?.credentialFingerprint ?? undefined,
});

const hubAccountName = (account: { readonly id: string }) => account.id.replace(/\.json$/i, "");

/** A failed probe that still carries windows keeps its last bars, marked stale. */
function showsBars(limits: Limits) {
  return limits.windows.length > 0 && limits.unavailable?.reason !== "unsupported";
}

export function collectLimitAccounts(snapshot: LimitsSnapshot): readonly LimitAccount[] {
  const accounts = new Map<string, LimitAccount>();
  const creditReports = new Map<string, LimitAccount>();
  const time = (account: LimitAccount) => Date.parse(account.limits.checkedAt);
  const merge = (key: string, next: LimitAccount) => {
    const currentCredits = creditReports.get(key);
    if (
      next.limits.resetCredits &&
      (!currentCredits ||
        time(next) > time(currentCredits) ||
        (time(next) === time(currentCredits) &&
          next.redeem &&
          "sourceId" in next.redeem &&
          !(currentCredits.redeem && "sourceId" in currentCredits.redeem)))
    ) {
      creditReports.set(key, next);
    }
    if (!showsBars(next.limits)) return;
    const previous = accounts.get(key);
    if (!previous) {
      accounts.set(key, next);
      return;
    }
    const winner = time(next) > time(previous) ? next : previous;
    accounts.set(key, {
      ...previous,
      displayName: previous.displayName ?? next.displayName,
      plan: winner.plan ?? previous.plan ?? next.plan,
      accentColor: previous.accentColor ?? next.accentColor,
      sourceLabel: previous.sourceLabel === null ? null : winner.sourceLabel,
      stale: winner.stale,
      limits: winner.limits,
    });
  };
  const native = providersWithLimits(snapshot.providers);
  const resolveKey = accountKeyResolver([
    ...native.map(nativeReport),
    ...snapshot.sources.flatMap((source) =>
      source.accounts.flatMap((account) =>
        account
          ? [
              {
                driver: account.driver,
                email: account.email,
                workspaceId: account.workspaceId,
                credentialFingerprint: account.usageLimits.credentialFingerprint ?? undefined,
              },
            ]
          : [],
      ),
    ),
  ]);
  for (const provider of native) {
    const limits = parseLimits(provider.usageLimits);
    if (!limits) continue;
    merge(resolveKey(nativeReport(provider)) ?? provider.instanceId, {
      key: provider.instanceId,
      driver: provider.driver,
      displayName: provider.displayName?.trim() || null,
      email: provider.auth.email ?? undefined,
      plan: provider.auth.label ?? undefined,
      accentColor: provider.accentColor ?? undefined,
      sourceLabel: null,
      redeem: { instanceId: provider.instanceId },
      limits,
      stale: limits.unavailable?.reason === "probeFailed",
    });
  }
  for (const source of snapshot.sources) {
    for (const account of source.accounts) {
      if (!account) continue;
      const limits = parseLimits(account.usageLimits);
      if (!limits) continue;
      const resolved = resolveKey({
        driver: account.driver,
        email: account.email,
        workspaceId: account.workspaceId,
        credentialFingerprint: limits.credentialFingerprint,
      });
      const key = `${source.id}:${account.id}${account.workspaceId ? `:${account.workspaceId}` : ""}`;
      merge(resolved ?? key, {
        key,
        driver: account.driver,
        displayName: account.email ? null : hubAccountName(account),
        email: account.email ?? undefined,
        plan: account.plan ?? undefined,
        accentColor: undefined,
        sourceLabel: source.label,
        redeem: limits.resetCredits?.nextCreditId
          ? {
              sourceId: source.id,
              accountId: account.id,
              creditId: limits.resetCredits.nextCreditId,
            }
          : null,
        limits,
        stale: limits.unavailable?.reason === "probeFailed",
      });
    }
  }
  return [...accounts].map(([key, account]) => {
    const report = creditReports.get(key);
    const credits = report?.limits.resetCredits;
    return {
      ...account,
      // The balance, credit ID and redemption target must come from the same read.
      redeem:
        credits?.availableCount && !report?.stale && !account.stale
          ? (report?.redeem ?? null)
          : null,
      limits: { ...account.limits, ...(credits ? { resetCredits: credits } : {}) },
    };
  });
}

export function limitsNotice(limits: Limits): string | null {
  if (limits.unavailable?.reason === "unsupported")
    return limits.unavailable.message ?? "This account has no subscription limits.";
  const pending = limits.awaitingPostResetReading?.length
    ? `${limits.awaitingPostResetReading.join(", ")}: Waiting for a post-reset reading.`
    : null;
  if (limits.unavailable?.reason === "probeFailed")
    return [limits.unavailable.message ?? "Could not read limits.", pending]
      .filter(Boolean)
      .join(" ");
  if (pending) return pending;
  return limits.windows.length === 0 ? "No limits reported." : null;
}

export interface LimitNotice {
  readonly driver: string | null;
  readonly subject: string;
  readonly message: string;
}

/**
 * What the bars cannot show: failed reads (with or without last-known bars), sources that
 * report nothing, and providers whose first check has not landed yet.
 */
export function collectLimitNotices(snapshot: LimitsSnapshot): readonly LimitNotice[] {
  const notices: LimitNotice[] = [];
  for (const provider of providersWithLimits(snapshot.providers)) {
    const subject = provider.displayName?.trim() || provider.driver;
    const limits = parseLimits(provider.usageLimits);
    if (!limits) {
      if (provider.auth.status === "authenticated")
        notices.push({
          driver: provider.driver,
          subject,
          message: "Limits not reported yet.",
        });
      continue;
    }
    if (limits.unavailable?.reason === "unsupported") continue;
    const notice = limitsNotice(limits);
    if (notice)
      notices.push({
        driver: provider.driver,
        subject,
        message:
          limits.windows.length > 0
            ? `${notice} Showing limits last read ${new Date(limits.checkedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.`
            : notice,
      });
  }
  for (const source of snapshot.sources) {
    if (source.error)
      notices.push({
        driver: null,
        subject: source.label,
        message: source.error,
      });
    else if (!source.accounts.some(Boolean))
      notices.push({
        driver: null,
        subject: source.label,
        message: "No accounts reported.",
      });
    for (const account of source.accounts) {
      if (!account) continue;
      const limits = parseLimits(account.usageLimits);
      const notice = limits ? limitsNotice(limits) : "Limits not reported yet.";
      if (notice)
        notices.push({
          driver: account.driver,
          subject: `${source.label} · ${account.email ?? hubAccountName(account)}`,
          message: notice,
        });
    }
  }
  return notices;
}

export function collectExternalUsageLinks(snapshot: LimitsSnapshot) {
  const links = new Map<
    string,
    {
      label: string;
      driver: string;
      url: string;
      message: string | undefined;
      accounts: string[];
    }
  >();
  for (const provider of providersWithLimits(snapshot.providers)) {
    const limits = parseLimits(provider.usageLimits);
    if (!limits?.externalUsage || provider.auth.status !== "authenticated") continue;
    const key = `${provider.driver}:${limits.externalUsage.url}`;
    const entry = links.get(key) ?? {
      ...limits.externalUsage,
      driver: provider.driver,
      message: limits.unavailable?.message,
      accounts: [],
    };
    entry.accounts.push(provider.displayName ?? provider.instanceId);
    links.set(key, entry);
  }
  return [...links.values()];
}

export interface LimitPoolMember {
  readonly account: LimitAccount;
  readonly window: LimitWindow;
  readonly refillPercent: number;
}

export interface LimitPoolWindow {
  readonly id: string;
  readonly kind: WindowKind;
  readonly label: string;
  readonly members: readonly LimitPoolMember[];
  readonly columns: ReadonlyArray<
    LimitPoolMember | { readonly account: LimitAccount; readonly window: null }
  >;
  readonly remainingPercent: number;
  readonly pace: LimitPace | null;
  readonly resets: ReadonlyArray<{
    readonly member: LimitPoolMember;
    readonly at: number;
    readonly restoresPercent: number;
  }>;
}

export interface LimitPool {
  readonly driver: string;
  readonly accounts: readonly LimitAccount[];
  readonly windows: readonly LimitPoolWindow[];
}

const WINDOW_KIND_ORDER: Record<WindowKind, number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

export const CURSOR_USAGE_WINDOWS = [
  {
    id: "totalPercentUsed",
    label: "Overall",
    description: "All usage on your plan this billing cycle.",
  },
  {
    id: "autoPercentUsed",
    label: "Cursor Models",
    description: "Grok, Composer, and Auto use this allowance.",
  },
  {
    id: "apiPercentUsed",
    label: "Other Models",
    description: "Usage allowance for third-party models such as Claude, GPT, and Gemini.",
  },
] as const;

function hasDuplicateCursorTotal(pool: LimitPool): boolean {
  if (pool.windows.length !== 2) return false;
  const total = pool.windows.find((window) => window.id === "totalPercentUsed");
  const auto = pool.windows.find((window) => window.id === "autoPercentUsed");
  return (
    total !== undefined &&
    auto !== undefined &&
    total.members.length === auto.members.length &&
    total.members.every(({ account, window }) =>
      account.limits.windows.some(
        (candidate) =>
          candidate.id === auto.id &&
          candidate.kind === auto.kind &&
          candidate.usedPercent === window.usedPercent &&
          candidate.resetsAt === window.resetsAt,
      ),
    )
  );
}

export function cursorUsageWindowDetails(id: string, pool: LimitPool) {
  const details = CURSOR_USAGE_WINDOWS.find((window) => window.id === id);
  return details &&
    ((pool.windows.length === 1 && id === "totalPercentUsed") || hasDuplicateCursorTotal(pool))
    ? { ...details, label: null, description: undefined }
    : details;
}

function cursorUsageWindowRank(id: string): number {
  const rank = CURSOR_USAGE_WINDOWS.findIndex((window) => window.id === id);
  return rank < 0 ? CURSOR_USAGE_WINDOWS.length : rank;
}

export function displayLimitWindows(pool: LimitPool) {
  if (pool.driver === "antigravity") {
    return [...pool.windows].sort(
      (left, right) =>
        Number(!left.id.startsWith("gemini-")) - Number(!right.id.startsWith("gemini-")) ||
        left.id
          .replace(/-(5h|weekly|quota)$/, "")
          .localeCompare(right.id.replace(/-(5h|weekly|quota)$/, "")) ||
        WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind],
    );
  }
  if (pool.driver !== "cursor") return pool.windows;
  const hasAuto = pool.windows.some((window) => window.id === "autoPercentUsed");
  const hasApi = pool.windows.some((window) => window.id === "apiPercentUsed");
  const hideTotal = (hasAuto && hasApi) || hasDuplicateCursorTotal(pool);
  return pool.windows
    .filter((window) => !hideTotal || window.id !== "totalPercentUsed")
    .sort((left, right) => cursorUsageWindowRank(left.id) - cursorUsageWindowRank(right.id));
}

const CODEX_PLAN_CAPACITY: Record<string, number> = {
  "ChatGPT Plus Subscription": 1,
  "ChatGPT Pro 100 Subscription": 5,
  "ChatGPT Pro 200 Subscription": 20,
};
// Claude's published plan multipliers describe the session allowance only.
const CLAUDE_SESSION_CAPACITY: Record<string, number> = {
  pro: 1,
  "max 5x": 5,
  "max 20x": 20,
  ultra: 20,
};

function planCapacity(account: LimitAccount, kind: WindowKind) {
  if (!account.plan) return undefined;
  if (account.driver === "codex" && (kind === "session" || kind === "weekly"))
    return CODEX_PLAN_CAPACITY[account.plan];
  if (account.driver === "claudeAgent" && kind === "session")
    return CLAUDE_SESSION_CAPACITY[
      account.plan
        .trim()
        .toLowerCase()
        .replace(/^claude\s+/, "")
        .replace(/\s+subscription$/, "")
    ];
  return undefined;
}

// Codex ids name slots, so pool by kind; other drivers' ids identify distinct allowances.
function poolKey(driver: string, window: LimitWindow): string {
  return driver === "codex" ? window.kind : `${window.kind}:${window.id}`;
}

export function resetMillis(window: LimitWindow): number | null {
  if (window.resetsAt === undefined) return null;
  const at = Date.parse(window.resetsAt);
  return Number.isFinite(at) ? at : null;
}

function poolMember(account: LimitAccount, reported: LimitWindow, now: number): LimitPoolMember {
  const spentWeekly =
    reported.kind === "session"
      ? account.limits.windows.find(
          (window) =>
            window.usedPercent >= 100 &&
            (account.driver === "claudeAgent"
              ? window.id === "seven_day"
              : account.driver === "codex" && window.kind === "weekly"),
        )
      : undefined;
  if (!spentWeekly) return { account, window: reported, refillPercent: reported.usedPercent };

  const weeklyReset = resetMillis(spentWeekly);
  const sessionReset = resetMillis(reported);
  const cutoff = Math.max(now, Date.parse(account.limits.checkedAt));
  let resetsAt: string | undefined;
  let refillPercent = 0;
  // A stale or missing clock cannot tell us when blocked quota becomes usable.
  if (
    weeklyReset !== null &&
    sessionReset !== null &&
    weeklyReset > cutoff &&
    sessionReset > cutoff
  ) {
    if (sessionReset <= weeklyReset) {
      resetsAt = spentWeekly.resetsAt;
      refillPercent = 100;
    } else if (reported.usedPercent >= 100) {
      resetsAt = reported.resetsAt;
      refillPercent = 100;
    } else {
      resetsAt = spentWeekly.resetsAt;
      refillPercent = 100 - reported.usedPercent;
    }
  }
  // Suppression is not session spending, so it has no session pace clock.
  const { windowDurationMins: _duration, resetsAt: _resetsAt, ...rest } = reported;
  return {
    account,
    window: { ...rest, usedPercent: 100, ...(resetsAt ? { resetsAt } : {}) },
    refillPercent,
  };
}

function poolWindows(accounts: readonly LimitAccount[], now: number): readonly LimitPoolWindow[] {
  const byKey = new Map<string, LimitPoolMember[]>();
  for (const account of accounts) {
    for (const reported of account.limits.windows) {
      const member = poolMember(account, reported, now);
      const pooled = poolKey(account.driver, member.window);
      const key = byKey.get(pooled)?.some((entry) => entry.account === account)
        ? `${member.window.kind}:${member.window.id}`
        : pooled;
      const list = byKey.get(key);
      if (list) list.push(member);
      else byKey.set(key, [member]);
    }
  }
  const pools = [...byKey].map(([key, members]): LimitPoolWindow => {
    const memberByAccount = new Map(members.map((member) => [member.account.key, member]));
    const first = members[0]!.window;
    const id = members[0]!.account.driver === "codex" ? key : first.id;
    // One unknown plan makes the pool incomparable by plan, so every member then counts once.
    const capacities = members.map((member) => planCapacity(member.account, first.kind));
    const weights = capacities.every((capacity) => capacity !== undefined)
      ? (capacities as number[])
      : members.map(() => 1);
    const weightOf = new Map(members.map((member, index) => [member, weights[index]!]));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const usedPercent =
      members.reduce((sum, member) => sum + member.window.usedPercent * weightOf.get(member)!, 0) /
      totalWeight;
    // Judge pace only for windows with live reset clocks; others add spend without elapsed time.
    const timed = members.flatMap((member) => {
      const share = elapsedShare(member.window, now);
      return share === null
        ? []
        : [
            {
              used: member.window.usedPercent,
              elapsed: share,
              weight: weightOf.get(member)!,
            },
          ];
    });
    const timedWeight = timed.reduce((sum, entry) => sum + entry.weight, 0);
    const timedUsed =
      timed.reduce((sum, entry) => sum + entry.used * entry.weight, 0) / timedWeight;
    const meanElapsed =
      timed.length > 0
        ? timed.reduce((sum, entry) => sum + entry.elapsed * entry.weight, 0) / timedWeight
        : null;
    const resets = members
      .flatMap((member) => {
        const at = resetMillis(member.window);
        return at === null || at <= now || member.account.stale
          ? []
          : [
              {
                member,
                at,
                restoresPercent: Math.round(
                  (member.refillPercent * weightOf.get(member)!) / totalWeight,
                ),
              },
            ];
      })
      .sort((left, right) => left.at - right.at);
    return {
      id,
      kind: first.kind,
      label: first.label,
      members,
      columns: accounts.map(
        (account) => memberByAccount.get(account.key) ?? { account, window: null },
      ),
      remainingPercent: Math.round(100 - usedPercent),
      pace: meanElapsed === null ? null : paceOfShares(timedUsed, meanElapsed),
      resets,
    };
  });
  return pools.sort((left, right) => WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind]);
}

export function collectLimitPools(
  accounts: readonly LimitAccount[],
  now: number,
): readonly LimitPool[] {
  const byDriver = new Map<string, LimitAccount[]>();
  for (const account of accounts) {
    const list = byDriver.get(account.driver);
    if (list) list.push(account);
    else byDriver.set(account.driver, [account]);
  }
  return [...byDriver].map(([driver, members]) => {
    const orderWindow = members
      .flatMap((account) => account.limits.windows)
      .sort((left, right) => WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind])[0];
    const orderReset = (account: LimitAccount) => {
      const window = account.limits.windows.find(
        (candidate) => orderWindow && poolKey(driver, candidate) === poolKey(driver, orderWindow),
      );
      return (
        (window ? resetMillis(poolMember(account, window, now).window) : null) ??
        Number.POSITIVE_INFINITY
      );
    };
    const name = (account: LimitAccount) =>
      (account.displayName ?? account.email ?? account.key).toLowerCase();
    const sorted = [...members].sort(
      (left, right) =>
        orderReset(left) - orderReset(right) ||
        name(left).localeCompare(name(right)) ||
        left.key.localeCompare(right.key),
    );
    return { driver, accounts: sorted, windows: poolWindows(sorted, now) };
  });
}

export function remainingPercent(window: LimitWindow): number {
  return Math.round(100 - window.usedPercent);
}

/** A reset time that has passed means the reported value predates the reset. */
export function resetPassed(window: { readonly resetsAt?: string | null }, now: number): boolean {
  return !!window.resetsAt && Date.parse(window.resetsAt) <= now;
}

export function elapsedShare(window: LimitWindow, now: number): number | null {
  const resetsAt = resetMillis(window);
  if (resetsAt === null || window.windowDurationMins === undefined || resetsAt <= now) return null;
  const length = window.windowDurationMins * MINUTE;
  if (length <= 0) return null;
  return Math.max(0, Math.min(1, (length - (resetsAt - now)) / length));
}

// Bars show quota remaining, so even pace tracks time remaining.
export function paceRemainingPercent(window: LimitWindow, now: number): number | null {
  const elapsed = elapsedShare(window, now);
  return elapsed === null ? null : Math.round((1 - elapsed) * 100);
}

export type LimitPace = "ahead" | "on" | "under";

function paceOfShares(usedPercent: number, elapsed: number): LimitPace {
  const gap = usedPercent - elapsed * 100;
  if (gap > 5) return "ahead";
  if (gap < -5) return "under";
  return "on";
}

export function formatDuration(ms: number): string {
  const remaining = Math.max(0, ms);
  const days = Math.floor(remaining / DAY);
  const hours = Math.floor((remaining % DAY) / HOUR);
  const minutes = Math.floor((remaining % HOUR) / MINUTE);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

/** Compact countdown for a bar chip; a passed reset is never shown as a countdown. */
export function formatResetsIn(window: LimitWindow, now: number): string | null {
  const resetsAt = resetMillis(window);
  if (resetsAt === null) return null;
  if (resetsAt <= now) return "reset due";
  if (resetsAt - now < MINUTE) return "<1m";
  return formatDuration(resetsAt - now);
}

export function resetCreditKey(account: ReturnType<typeof collectLimitAccounts>[number]) {
  if (!account.redeem) return undefined;
  const pool = account.limits.resetCredits;
  return (
    pool?.nextCreditId ??
    JSON.stringify([account.redeem, pool?.availableCount, account.limits.checkedAt])
  );
}

/** A previous allowance is no longer evidence once that window's reset has passed. */
function currentWindows(limits: RawLimits, now: number): RawLimits {
  const windows = limits.windows ?? [];
  const expired = windows.flatMap((window) =>
    window && resetPassed(window, now) ? [window.label] : [],
  );
  if (!expired.length) return limits;
  return {
    ...limits,
    windows: windows.filter((window) => window && !resetPassed(window, now)),
    awaitingPostResetReading: expired,
  };
}

/** Use the capture time for saved chat cards, and the current time for live views. */
export function usageSnapshotAt(snapshot: LimitsSnapshot, now: number) {
  return {
    providers: snapshot.providers.map((provider) =>
      provider.usageLimits
        ? { ...provider, usageLimits: currentWindows(provider.usageLimits, now) }
        : provider,
    ),
    sources: snapshot.sources.map((source) => ({
      ...source,
      accounts: source.accounts.map((account) =>
        account ? { ...account, usageLimits: currentWindows(account.usageLimits, now) } : account,
      ),
    })),
  };
}

export function phoneLimitSnapshot(
  providers: Config["providers"],
  sources: Config["usageLimitSources"],
) {
  const snapshot = usageSnapshotAt(limitsSnapshot(providers, sources), Date.now());
  return {
    accounts: collectLimitAccounts(snapshot).map((account) => ({
      id: account.key,
      label: account.displayName || account.email || account.driver,
      provider: account.driver,
      plan: account.plan,
      stale: account.stale,
      checkedAt: account.limits.checkedAt,
      windows: account.limits.windows,
      credits: account.limits.resetCredits?.availableCount,
      creditId: resetCreditKey(account),
    })),
    notices: collectLimitNotices(snapshot),
    links: collectExternalUsageLinks(snapshot),
  };
}
