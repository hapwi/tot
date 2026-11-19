// Limits view adapted from T3 Code's usage/UsageLimits.tsx and UsageLimitsPooled.tsx
// (MIT, backend/LICENSE), narrowed to Tot's single host.
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useDirectChat } from "@/components/chat/chat-context";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { ProviderIcon } from "@/components/provider-icon";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  GaugeIcon,
  RefreshCwIcon,
  RotateCwIcon,
  TicketIcon,
  TrendingDownIcon,
  TrendingUpIcon,
  TriangleAlertIcon,
  XIcon,
} from "@/components/icons";
import { providerLabel } from "@/lib/provider-label";
import { cn } from "@/lib/utils";
import type { ChatRpc } from "@/lib/chat/rpc";
import {
  collectExternalUsageLinks,
  collectLimitAccounts,
  collectLimitNotices,
  usageSnapshotAt,
  collectLimitPools,
  cursorUsageWindowDetails,
  displayLimitWindows,
  formatDuration,
  formatResetsIn,
  limitsSnapshot,
  paceRemainingPercent,
  remainingPercent,
  resetPassed,
  type LimitAccount,
  type LimitNotice,
  type LimitPace,
  type LimitPool,
  type LimitPoolWindow,
  type LimitWindow,
  type LimitsSnapshot,
  type ResetCreditInput,
} from "../../../src/shared/usage-limits.ts";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// ---------------------------------------------------------------------------------------------
// Live limits feed. One subscription per host outlives the dialog, so reopening renders the
// last snapshot at once and a refresh never blanks bars that are already on screen.

type FeedState = {
  readonly snapshot: LimitsSnapshot | null;
  readonly connectionError: string | null;
  readonly refreshError: string | null;
  readonly refreshing: boolean;
};

type Feed = {
  state: FeedState;
  readonly listeners: Set<() => void>;
  users: number;
  refreshAfter: number;
  rpc: ChatRpc | null;
  stop: (() => void) | null;
};

const IDLE: FeedState = {
  snapshot: null,
  connectionError: null,
  refreshError: null,
  refreshing: false,
};
// Match the checker: show the live cache on open, then refresh at most every five minutes.
const AUTO_REFRESH_MS = 5 * 60_000;
const feeds = new Map<string, Feed>();

function feedFor(key: string): Feed {
  let feed = feeds.get(key);
  if (!feed) {
    feed = {
      state: IDLE,
      listeners: new Set(),
      users: 0,
      refreshAfter: 0,
      rpc: null,
      stop: null,
    };
    feeds.set(key, feed);
  }
  return feed;
}

function setFeed(feed: Feed, patch: Partial<FeedState>) {
  feed.state = { ...feed.state, ...patch };
  for (const listener of feed.listeners) listener();
}

function startFeed(feed: Feed, rpc: ChatRpc) {
  let disposed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let cancel = () => {};
  let providers: Parameters<typeof limitsSnapshot>[0];
  let sources: Parameters<typeof limitsSnapshot>[1];
  const publish = () =>
    setFeed(feed, {
      snapshot: limitsSnapshot(providers, sources),
      connectionError: null,
    });
  const connect = () => {
    const stream = rpc.subscribe("subscribeServerConfig", { usageLimitSources: true }, (event) => {
      if (disposed) return;
      attempt = 0;
      if (event.type === "snapshot") {
        providers = event.config.providers;
        sources = event.config.usageLimitSources ?? sources;
        publish();
      } else if (event.type === "providerStatuses") {
        providers = event.payload.providers;
        publish();
      } else if (event.type === "usageLimitSourcesUpdated") {
        sources = event.payload.sources;
        if (providers) publish();
      }
    });
    cancel = stream.cancel;
    const again = (error?: unknown) => {
      if (disposed) return;
      // Keep the last snapshot on screen; say only that it may be out of date.
      setFeed(feed, {
        connectionError: error ? message(error) : "The limits stream ended.",
      });
      retry = setTimeout(connect, Math.min(30_000, 2_000 * 2 ** attempt++));
    };
    void stream.done.then(() => again(), again);
  };
  connect();
  return () => {
    disposed = true;
    clearTimeout(retry);
    cancel();
  };
}

/** Keeps the host's limits subscribed while any caller is mounted and returns the latest state. */
export function useLimitsFeed(key: string | null, rpc: ChatRpc | null) {
  const feed = key ? feedFor(key) : null;
  useEffect(() => {
    if (!feed || !rpc) return;
    feed.users++;
    if (feed.rpc !== rpc) {
      feed.stop?.();
      feed.rpc = rpc;
      feed.stop = startFeed(feed, rpc);
    }
    return () => {
      feed.users--;
      if (feed.users === 0) {
        feed.stop?.();
        feed.stop = null;
        feed.rpc = null;
      }
    };
  }, [feed, rpc]);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!feed) return () => {};
      feed.listeners.add(listener);
      return () => feed.listeners.delete(listener);
    },
    [feed],
  );
  const state = useSyncExternalStore(
    subscribe,
    () => feed?.state ?? IDLE,
    () => feed?.state ?? IDLE,
  );
  const refresh = useCallback(
    async (automatic = false) => {
      if (!feed || !rpc || feed.state.refreshing) return;
      if (automatic && Date.now() < feed.refreshAfter) return;
      setFeed(feed, { refreshing: true, refreshError: null });
      try {
        // Fresh probes publish through the subscription; the reply only says they finished.
        await rpc.request("server.refreshProviders", { fresh: true });
      } catch (error) {
        setFeed(feed, { refreshError: message(error) });
      } finally {
        feed.refreshAfter = Date.now() + AUTO_REFRESH_MS;
        setFeed(feed, { refreshing: false });
      }
    },
    [feed, rpc],
  );
  return { ...state, refresh };
}

// ---------------------------------------------------------------------------------------------
// Presentation

const BAR_COLOR: Record<string, string> = {
  codex: "var(--foreground)",
  claudeAgent: "#d97757",
  grok: "color-mix(in oklab, var(--foreground) 72%, var(--background))",
  cursor: "#8b8b8b",
  opencode: "#5b9bbd",
  antigravity: "#8c7bd1",
  pi: "#4d9f8a",
  muse: "#0866ff",
};
const barColor = (driver: string, accent?: string) =>
  (accent && /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(accent) ? accent : undefined) ??
  BAR_COLOR[driver] ??
  "var(--foreground)";

const PACE: Record<LimitPace, { label: string; Icon: typeof GaugeIcon }> = {
  ahead: {
    label: "Ahead of pace: spending faster than the window elapses",
    Icon: TrendingUpIcon,
  },
  on: { label: "On pace with the window", Icon: GaugeIcon },
  under: {
    label: "Under pace: headroom left for the rest of the window",
    Icon: TrendingDownIcon,
  },
};

function PaceIcon({ pace }: { pace: LimitPace }) {
  const { label, Icon } = PACE[pace];
  return (
    <span role="img" aria-label={label} title={label} className="inline-flex text-muted-foreground">
      <Icon className="size-3.5" />
    </span>
  );
}

const resetsLabel = (window: LimitWindow, now: number) => {
  const text = formatResetsIn(window, now);
  return text === null ? null : text === "reset due" ? text : `resets in ${text}`;
};

const timestamp = (value: string | number) =>
  new Date(value).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

// The tick sits in a transparent gap cut from the track, clamped inside at 0% and 100%.
function paceMarkStyles(timeLeft: number | null) {
  if (timeLeft === null) return null;
  const at = `clamp(3px, ${timeLeft}%, calc(100% - 3px))`;
  const [left, right] = [`calc(${at} - 3px)`, `calc(${at} + 3px)`];
  const [near, far] = ["-1px", "calc(100% + 1px)"];
  return {
    tick: { left: at } satisfies CSSProperties,
    gap: {
      clipPath: `polygon(${near} ${near}, ${left} ${near}, ${left} ${far}, ${right} ${far}, ${right} ${near}, ${far} ${near}, ${far} ${far}, ${near} ${far})`,
    } satisfies CSSProperties,
    // The track is painted on the focusable button, which a clip would cut its focus ring from.
    gappedTrack: {
      backgroundColor: "transparent",
      backgroundImage: `linear-gradient(to right, var(--color-muted) ${left}, transparent ${left}, transparent ${right}, var(--color-muted) ${right})`,
    } satisfies CSSProperties,
  };
}

/** Below 6px there is no room for the gap and tick, so the segment draws neither. */
function usePaceMark(timeLeft: number | null) {
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [roomy, setRoomy] = useState(false);
  useLayoutEffect(() => {
    if (!bar) return;
    const measure = () => setRoomy(bar.getBoundingClientRect().width >= 6);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [bar]);
  return [setBar, roomy ? paceMarkStyles(timeLeft) : null] as const;
}

function accountName(account: LimitAccount) {
  return account.displayName ?? account.email ?? providerLabel(account.driver);
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words text-foreground tabular-nums">{children}</span>
    </div>
  );
}

const OUTCOME: Record<string, string> = {
  reset: "Reset applied. Your windows have cleared.",
  nothingToReset: "Nothing to reset right now.",
  noCredit: "No reset credit left.",
  alreadyRedeemed: "That credit was already redeemed.",
};

type Redeem = (account: LimitAccount, input: ResetCreditInput) => Promise<void>;

function SegmentDetails({
  account,
  window,
  restores,
  now,
  redeem,
  busy,
  onDone,
}: {
  account: LimitAccount;
  window: LimitWindow;
  restores: number | undefined;
  now: number;
  redeem: Redeem | null;
  busy: boolean;
  onDone: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const timeLeft = paceRemainingPercent(window, now);
  const resets = formatResetsIn(window, now);
  const credits = account.limits.resetCredits;
  const expires = credits?.nextExpiresAt
    ? formatDuration(Date.parse(credits.nextExpiresAt) - now)
    : null;
  return (
    <div className="flex flex-col gap-2.5 p-1 text-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <ProviderIcon driverKind={account.driver} className="size-4" />
          <span className="truncate">{accountName(account)}</span>
        </span>
        {account.email && account.displayName ? (
          <span className="truncate text-muted-foreground">{account.email}</span>
        ) : null}
      </div>
      <div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        {account.plan ? <Row label="Plan">{account.plan}</Row> : null}
        {account.sourceLabel ? <Row label="Via">{account.sourceLabel}</Row> : null}
        <Row label="Checked">{timestamp(account.limits.checkedAt)}</Row>
      </div>
      <div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        <Row label="Left">{remainingPercent(window)}%</Row>
        {window.resetsAt ? (
          <Row label="Resets">
            {resetPassed(window, now)
              ? `${timestamp(window.resetsAt)} · passed, awaiting a new check`
              : `${timestamp(window.resetsAt)}${resets ? ` · in ${resets}` : ""}`}
          </Row>
        ) : null}
        {timeLeft !== null ? <Row label="Even pace">{timeLeft}% left by now</Row> : null}
        {restores ? <Row label="Restores">+{restores}% of pool</Row> : null}
      </div>
      {account.stale ? (
        <p className="border-t border-border/60 pt-2.5 text-muted-foreground">
          The latest check failed. These are the last reported limits.
        </p>
      ) : null}
      {redeem &&
      account.redeem &&
      credits &&
      credits.availableCount > 0 &&
      (!credits.nextExpiresAt || Date.parse(credits.nextExpiresAt) > now) ? (
        <div className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
          <span className="text-muted-foreground tabular-nums">
            {credits.availableCount}{" "}
            {credits.availableCount === 1 ? "reset credit" : "reset credits"} banked
            {expires ? ` · next expires in ${expires}` : ""}
          </span>
          {confirming ? (
            <div className="flex flex-col gap-2 rounded-lg bg-muted/60 p-2.5">
              <span className="text-foreground">
                Redeem one credit and clear this account’s current windows? This cannot be undone.
              </span>
              <div className="flex justify-end gap-1.5">
                <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
                  Cancel
                </Button>
                <Button
                  size="xs"
                  disabled={busy}
                  onClick={() => {
                    onDone();
                    void redeem(account, account.redeem!);
                  }}
                >
                  Use credit
                </Button>
              </div>
            </div>
          ) : (
            <Button
              size="xs"
              variant="outline"
              className="self-start"
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              {busy ? "Using…" : "Use reset"}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

function ResetChip({ resets, credits }: { resets: string | null; credits: number }) {
  if (!resets && !credits) return null;
  return (
    <span className="ms-auto flex min-w-0 items-center gap-1.5 overflow-hidden rounded-md bg-background/85 px-1.5 py-0.5 text-ui-2xs whitespace-nowrap text-foreground tabular-nums">
      {resets ? (
        <span className="inline-flex items-center gap-1">
          <RotateCwIcon className="size-3" />
          {resets}
        </span>
      ) : null}
      {credits ? (
        <>
          {resets ? <span className="text-muted-foreground">·</span> : null}
          <span className="inline-flex items-center gap-0.5 font-medium">
            <TicketIcon className="size-3" />
            {credits}
          </span>
        </>
      ) : null}
    </span>
  );
}

function PoolSegment({
  account,
  window,
  restores,
  refillPercent,
  color,
  now,
  index,
  showAccountName,
  redeem,
  busy,
}: {
  account: LimitAccount;
  window: LimitWindow;
  restores: number | undefined;
  refillPercent: number;
  color: string;
  now: number;
  index: number;
  showAccountName: boolean;
  redeem: Redeem | null;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const remaining = remainingPercent(window);
  const timeLeft = paceRemainingPercent(window, now);
  const [segmentRef, paceMark] = usePaceMark(timeLeft);
  const resets = formatResetsIn(window, now);
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  const name = accountName(account);
  const label = `${name}: ${remaining}% left${resets ? `, ${resetsLabel(window, now)}` : ""}${
    timeLeft === null ? "" : `, ${timeLeft}% of the window left`
  }${credits ? `, ${credits} reset ${credits === 1 ? "credit" : "credits"} banked` : ""}${
    account.stale ? ", last check failed" : ""
  }`;
  const details = (
    <SegmentDetails
      account={account}
      window={window}
      restores={restores}
      now={now}
      redeem={redeem}
      busy={busy}
      onDone={() => setOpen(false)}
    />
  );
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            ref={segmentRef}
            type="button"
            aria-label={label}
            style={{ gridColumn: index, gridRow: 1, ...paceMark?.gappedTrack }}
            className="relative h-5 min-w-0 cursor-pointer rounded-lg bg-muted text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-[state=open]:ring-1 data-[state=open]:ring-border @lg/pool:h-8"
          >
            <span aria-hidden className="absolute inset-0 overflow-hidden rounded-lg">
              <span className="absolute inset-0" style={paceMark?.gap}>
                <span
                  className={cn(
                    "absolute inset-y-0 left-0 rounded-lg opacity-35",
                    account.stale && "opacity-20",
                  )}
                  style={{ width: `${remaining}%`, backgroundColor: color }}
                />
                {remaining < 100 &&
                refillPercent > 0 &&
                resets &&
                !resetPassed(window, now) &&
                !account.stale ? (
                  <span
                    className="absolute inset-y-0 right-0 opacity-20"
                    style={{
                      width: `${Math.min(100 - remaining, refillPercent)}%`,
                      backgroundImage: `repeating-linear-gradient(135deg, ${color} 0 1px, transparent 1px 5px)`,
                    }}
                  />
                ) : null}
              </span>
            </span>
            {paceMark ? (
              <span
                aria-hidden
                className="absolute inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
                style={paceMark.tick}
              />
            ) : null}
            <span
              aria-hidden
              className="absolute inset-0 flex items-center justify-center text-[0.625rem] leading-none font-medium text-foreground/80 tabular-nums @lg/pool:hidden"
            >
              {index}
            </span>
            <span
              aria-hidden
              className="relative hidden h-full min-w-0 items-center gap-1.5 overflow-hidden px-2 text-xs @lg/pool:flex"
            >
              {showAccountName ? (
                <>
                  <span className="min-w-0 truncate font-medium text-foreground">{name}</span>
                  <span className="shrink-0 font-medium text-foreground tabular-nums">
                    {remaining}%
                  </span>
                </>
              ) : null}
              <ResetChip resets={resets} credits={credits} />
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" sideOffset={6} className="w-72 max-w-[calc(100vw-2rem)]">
          {details}
        </PopoverContent>
      </Popover>
      {/* Narrow bars carry an index; this legend names each one with its numbers. */}
      <span
        aria-hidden
        style={{ gridColumn: "1 / -1", gridRow: index + 1 }}
        className="flex min-w-0 items-center gap-2 px-0.5 text-xs @lg/pool:hidden"
      >
        <span className="relative inline-flex size-4 shrink-0 items-center justify-center rounded-md text-[0.625rem] leading-none font-medium text-foreground/80 tabular-nums">
          <span
            className="absolute inset-0 rounded-md opacity-35"
            style={{ backgroundColor: color }}
          />
          <span className="relative">{index}</span>
        </span>
        <span className="min-w-0 truncate font-medium text-foreground">{name}</span>
        <span className="shrink-0 font-medium text-foreground tabular-nums">{remaining}%</span>
        <span className="ms-auto flex shrink-0 items-center gap-1.5 text-ui-2xs text-muted-foreground tabular-nums">
          {resets ? (
            <span className="inline-flex items-center gap-1">
              <RotateCwIcon className="size-3" />
              {resets}
            </span>
          ) : null}
          {credits ? (
            <span className="inline-flex items-center gap-0.5 font-medium text-foreground">
              <TicketIcon className="size-3" />
              {credits}
            </span>
          ) : null}
        </span>
      </span>
    </>
  );
}

function PoolWindowCard({
  pool,
  color,
  now,
  label,
  description,
  redeem,
  busyKey,
}: {
  pool: LimitPoolWindow;
  color: string;
  now: number;
  label: string | null | undefined;
  description: string | undefined;
  redeem: Redeem | null;
  busyKey: string | null;
}) {
  const nextRefill = pool.resets.find((reset) => reset.restoresPercent > 0);
  const restores = new Map(
    pool.resets.map((reset) => [reset.member.account.key, reset.restoresPercent]),
  );
  return (
    <div className="grid items-center gap-x-6 gap-y-3 rounded-xl border border-border/60 p-4 md:grid-cols-[11rem_minmax(0,1fr)]">
      <div className="flex flex-col gap-1">
        {label !== null ? (
          <span className="text-sm font-medium text-foreground">{label ?? pool.label}</span>
        ) : null}
        <span className="flex items-baseline gap-2">
          <span className="text-3xl font-medium text-foreground tabular-nums">
            {pool.remainingPercent}%
          </span>
          <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
            <span>left</span>
            {pool.pace ? <PaceIcon pace={pool.pace} /> : null}
          </span>
        </span>
        {nextRefill && pool.columns.length > 1 ? (
          <span className="text-xs font-medium text-foreground tabular-nums">
            ↻ +{nextRefill.restoresPercent}%
          </span>
        ) : null}
      </div>
      <div className="@container/pool min-w-0">
        <div
          className="grid gap-1"
          style={{
            gridTemplateColumns: `repeat(${pool.columns.length}, minmax(0, 1fr))`,
          }}
        >
          {pool.columns.map((member, position) =>
            member.window ? (
              <PoolSegment
                key={member.account.key}
                account={member.account}
                window={member.window}
                restores={restores.get(member.account.key)}
                refillPercent={member.refillPercent}
                color={
                  member.account.accentColor
                    ? barColor(member.account.driver, member.account.accentColor)
                    : color
                }
                now={now}
                index={position + 1}
                showAccountName={pool.columns.length > 1}
                redeem={redeem}
                busy={busyKey === member.account.key}
              />
            ) : null,
          )}
        </div>
      </div>
      {description ? (
        <p className="text-xs text-muted-foreground md:col-span-2">{description}</p>
      ) : null}
    </div>
  );
}

/** One provider's pooled bars; the chat limits visual reuses it without redemption. */
export function PoolSection({
  pool,
  now,
  redeem = null,
  busyKey = null,
}: {
  pool: LimitPool;
  now: number;
  redeem?: Redeem | null;
  busyKey?: string | null;
}) {
  const label = providerLabel(pool.driver);
  return (
    <section className="flex flex-col gap-3" aria-label={`${label} limits`}>
      <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
        <ProviderIcon driverKind={pool.driver} className="size-4" />
        {label}
      </h2>
      {displayLimitWindows(pool).map((window) => {
        const details =
          pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool) : undefined;
        return (
          <PoolWindowCard
            key={`${window.kind}:${window.id}`}
            pool={window}
            color={barColor(pool.driver)}
            now={now}
            label={details?.label}
            description={details?.description}
            redeem={redeem}
            busyKey={busyKey}
          />
        );
      })}
    </section>
  );
}

function LimitsSkeleton() {
  return (
    <div role="status" aria-label="Reading provider limits" className="flex flex-col gap-8">
      {[0, 1].map((key) => (
        <div key={key} className="flex flex-col gap-3">
          <Skeleton className="h-5 w-24" />
          <div className="grid items-center gap-x-6 gap-y-3 rounded-xl border border-border/60 p-4 md:grid-cols-[11rem_minmax(0,1fr)]">
            <div className="flex flex-col gap-2">
              <Skeleton className="h-4 w-16" />
              <Skeleton className="h-8 w-24" />
            </div>
            <Skeleton className="h-5 w-full rounded-lg md:h-8" />
          </div>
        </div>
      ))}
    </div>
  );
}

const HIDDEN_KEY = "tot:usage-limits:hidden-providers";
function readHidden(): Set<string> {
  try {
    const value = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return new Set(Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}
function writeHidden(hidden: ReadonlySet<string>) {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]));
  } catch {
    // A private window keeps the filter for this session only.
  }
}

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function UsageView({
  rpc,
  environmentId = null,
  closable = false,
}: {
  rpc: ChatRpc | null;
  environmentId?: string | null;
  closable?: boolean;
}) {
  const feed = useLimitsFeed(rpc ? (environmentId ?? "default") : null, rpc);
  const now = useNow();
  const [hidden, setHidden] = useState<Set<string>>(readHidden);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const snapshot = feed.snapshot;
  const { refresh } = feed;
  const canAutoRefresh = snapshot !== null && feed.connectionError === null;
  useEffect(() => {
    if (canAutoRefresh) void refresh(true);
  }, [canAutoRefresh, refresh]);

  const view = useMemo(() => {
    if (!snapshot) return null;
    const current = usageSnapshotAt(snapshot, now);
    const pools = collectLimitPools(collectLimitAccounts(current), now);
    const notices = collectLimitNotices(current);
    const links = collectExternalUsageLinks(snapshot);
    const drivers = [
      ...new Set([
        ...pools.map((pool) => pool.driver),
        ...notices.flatMap((notice) => (notice.driver ? [notice.driver] : [])),
        ...links.map((link) => link.driver),
      ]),
    ];
    return { pools, notices, links, drivers };
  }, [snapshot, now]);

  const drivers = view?.drivers ?? [];
  const shown = drivers.filter((driver) => !hidden.has(driver));
  const toggle = (driver: string, visible: boolean) => {
    setHidden((current) => {
      const next = new Set(current);
      if (visible) next.delete(driver);
      else next.add(driver);
      writeHidden(next);
      return next;
    });
  };
  const filterLabel =
    drivers.length === 0
      ? "Providers"
      : shown.length === drivers.length
        ? drivers.length === 1
          ? providerLabel(drivers[0])
          : `${drivers.length} providers`
        : shown.length === 1
          ? providerLabel(shown[0])
          : `${shown.length} of ${drivers.length} providers`;

  const redeem: Redeem | null =
    rpc && !feed.connectionError
      ? async (account, input) => {
          setBusyKey(account.key);
          setStatus(null);
          try {
            const receipt = await rpc.request("provider.consumeResetCredit", input, {
              mutation: true,
            });
            setStatus(
              `${accountName(account)}: ${receipt.warning ?? OUTCOME[receipt.outcome] ?? "Done."}`,
            );
            void feed.refresh();
          } catch (error) {
            setStatus(
              `${accountName(account)}: ${message(error) || "Could not use the reset credit."}`,
            );
          } finally {
            setBusyKey(null);
          }
        }
      : null;

  const pools = view?.pools.filter((pool) => !hidden.has(pool.driver)) ?? [];
  const notices =
    view?.notices.filter((notice) => !notice.driver || !hidden.has(notice.driver)) ?? [];
  const links = view?.links.filter((link) => !hidden.has(link.driver)) ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-12 items-center gap-1 border-b border-border px-3 py-2 sm:px-4">
        <nav aria-label="Usage filters" className="mr-auto flex min-w-0 items-center gap-1 text-sm">
          <DialogTitleOrSpan closable={closable} />
          <span aria-hidden className="text-muted-foreground/50">
            /
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                disabled={drivers.length === 0}
                aria-label={`Providers: ${filterLabel}`}
                className="min-w-0 px-2 font-medium"
              >
                <span className="truncate">{filterLabel}</span>
                <ChevronDownIcon className="text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-48">
              {drivers.map((driver) => (
                <DropdownMenuCheckboxItem
                  key={driver}
                  checked={!hidden.has(driver)}
                  onSelect={(event) => event.preventDefault()}
                  onCheckedChange={(checked) => toggle(driver, checked === true)}
                >
                  <ProviderIcon driverKind={driver} className="size-4" />
                  {providerLabel(driver)}
                </DropdownMenuCheckboxItem>
              ))}
              {hidden.size > 0 ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => {
                      setHidden(new Set());
                      writeHidden(new Set());
                    }}
                  >
                    Show all providers
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </nav>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={feed.refreshing ? "Refreshing limits" : "Refresh limits"}
          title="Refresh limits"
          disabled={!rpc || feed.refreshing}
          onClick={() => void feed.refresh()}
          className="text-muted-foreground hover:text-foreground pointer-coarse:size-11"
        >
          <RefreshCwIcon className={cn(feed.refreshing && "motion-safe:animate-spin")} />
        </Button>
        {closable ? (
          <DialogClose asChild>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Close"
              className="text-muted-foreground hover:text-foreground pointer-coarse:size-11"
            >
              <XIcon />
            </Button>
          </DialogClose>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        <div className="mx-auto flex max-w-4xl flex-col gap-8" aria-busy={feed.refreshing}>
          {feed.refreshError ? (
            <p role="status" className="text-xs text-muted-foreground">
              Could not refresh limits: {feed.refreshError}
            </p>
          ) : null}
          {!rpc ? (
            <p className="text-sm text-muted-foreground">
              Connect to Tot to see your providers’ subscription limits.
            </p>
          ) : !view ? (
            feed.connectionError ? (
              <p role="alert" className="text-sm text-muted-foreground">
                Could not read limits from the Tot host: {feed.connectionError}
              </p>
            ) : (
              <LimitsSkeleton />
            )
          ) : (
            <>
              {feed.connectionError ? (
                <p role="status" className="text-xs text-muted-foreground">
                  Lost the live connection. Showing the last limits received; reconnecting…
                </p>
              ) : null}
              {status ? (
                <p role="status" className="text-sm text-foreground">
                  {status}
                </p>
              ) : null}
              {pools.length === 0 && notices.length === 0 && links.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {drivers.length > 0 && shown.length === 0
                    ? "Every provider is filtered out."
                    : "No provider on this Tot host reports subscription limits."}
                </p>
              ) : null}
              {pools.map((pool) => (
                <PoolSection
                  key={pool.driver}
                  pool={pool}
                  now={now}
                  redeem={redeem}
                  busyKey={busyKey}
                />
              ))}
              <LimitExtras links={links} notices={notices} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** What bars cannot show: external usage pages and stale, failed or missing reads. */
export function LimitExtras({
  links,
  notices,
}: {
  links: ReturnType<typeof collectExternalUsageLinks>;
  notices: readonly LimitNotice[];
}) {
  return (
    <>
      {links.map((link) => (
        <section
          key={`${link.driver}:${link.url}`}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 p-4"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="text-sm font-medium">{link.label}</h2>
            <p className="text-xs break-words text-muted-foreground">{link.accounts.join(", ")}</p>
            {link.message ? (
              <p className="max-w-xl text-xs text-muted-foreground">{link.message}</p>
            ) : null}
          </div>
          <Button asChild variant="ghost" size="xs">
            <a href={link.url} target="_blank" rel="noreferrer">
              Manage usage
              <ArrowUpRightIcon className="size-3.5" />
            </a>
          </Button>
        </section>
      ))}
      {notices.length > 0 ? (
        <ul className="flex flex-col gap-2 rounded-xl border border-border/60 p-4 text-xs">
          {notices.map((notice) => (
            <li
              key={`${notice.subject}:${notice.message}`}
              className="flex items-start gap-2 text-muted-foreground"
            >
              {notice.driver ? (
                <ProviderIcon driverKind={notice.driver} className="mt-px size-3.5" />
              ) : (
                <TriangleAlertIcon className="mt-px size-3.5 text-amber-600 dark:text-amber-400" />
              )}
              <span className="min-w-0 break-words">
                <span className="font-medium text-foreground">{notice.subject}</span>{" "}
                {notice.message}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function DialogTitleOrSpan({ closable }: { closable: boolean }) {
  const className = "px-1 text-sm font-normal text-muted-foreground";
  return closable ? (
    <DialogTitle className={className}>Usage</DialogTitle>
  ) : (
    <span className={className}>Usage</span>
  );
}

export function UsageDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const session = useDirectChat();
  const rpc = session?.thread.rpc ?? null;
  const key = session?.environmentId ?? null;
  // Prefetch while connected so opening the dialog shows limits immediately.
  useLimitsFeed(rpc ? (key ?? "default") : null, rpc);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(48rem,calc(100dvh-3rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
      >
        <DialogDescription className="sr-only">
          Subscription limits for the providers on this Tot host.
        </DialogDescription>
        {open && <UsageView rpc={rpc} environmentId={key} closable />}
      </DialogContent>
    </Dialog>
  );
}
