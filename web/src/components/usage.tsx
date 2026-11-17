// Adapted to Tot's single-host UI from T3 Code's UsagePage/UsageLimits (MIT, backend/LICENSE).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDirectChat } from "@/components/chat/chat-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ChartLineIcon, RefreshCwIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import {
  compatibleUsage,
  summarizeUsage,
  usageCount,
  usageLimits,
  usageUsd,
  usageWindow,
  type UsageSummary,
} from "../../../src/shared/usage.ts";
import type { ChatRpc } from "@/lib/chat/rpc";
import type { ChatMethods } from "../../../src/shared/chat-contracts.ts";

type Config = ChatMethods["server.getConfig"]["output"];
type Model = ReturnType<typeof summarizeUsage>["models"][number];
const control =
  "h-8 rounded-lg border border-border bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const timestamp = (value: string) =>
  new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function UsageChart({
  periods,
  metric,
}: {
  periods: ReturnType<typeof summarizeUsage>["periods"];
  metric: "cost" | "tokens";
}) {
  const maximum = Math.max(1, ...periods.map((p) => p[metric]));
  const width = 860 / Math.max(1, periods.length);
  return (
    <svg
      viewBox="0 0 900 190"
      role="img"
      aria-label={`${metric === "cost" ? "Estimated cost" : "Tokens"} over time`}
      className="h-48 w-full text-primary"
    >
      <title>{metric === "cost" ? "Estimated cost" : "Token usage"} over time</title>
      <line x1="20" y1="160" x2="880" y2="160" stroke="currentColor" opacity=".15" />
      {periods.map((p, i) => (
        <g key={p.time}>
          <rect
            x={20 + i * width}
            y={160 - (p[metric] / maximum) * 135}
            width={Math.max(1, width - 2)}
            height={(p[metric] / maximum) * 135}
            rx="2"
            fill="currentColor"
            opacity=".8"
          >
            <title>
              {p.time}: {metric === "cost" ? usageUsd(p.cost) : usageCount(p.tokens)}
            </title>
          </rect>
          {(i === 0 ||
            i === periods.length - 1 ||
            (periods.length > 4 && i % Math.ceil(periods.length / 5) === 0)) && (
            <text x={20 + i * width} y="183" fill="currentColor" opacity=".6" fontSize="11">
              {p.time.length > 10
                ? new Date(p.time).toLocaleTimeString([], { hour: "numeric" })
                : p.time.slice(5)}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}

function Limits({
  config,
  rpc,
  onSaved,
}: {
  config: Config;
  rpc: ChatRpc | null;
  onSaved: () => void;
}) {
  const limits = usageLimits(config.providers, config.usageLimitSources);
  const [choice, setChoice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const reset = async (input: ChatMethods["provider.consumeResetCredit"]["input"]) => {
    if (!rpc) return;
    setSaving(true);
    setNotice(null);
    try {
      const receipt = await rpc.request("provider.consumeResetCredit", input, { mutation: true });
      setNotice(
        {
          reset: "Reset applied.",
          nothingToReset: "These windows do not need a reset.",
          noCredit: "No reset credit is available.",
          alreadyRedeemed: "This credit was already used.",
        }[receipt.outcome] + (receipt.warning ? ` ${receipt.warning}` : ""),
      );
      setChoice(null);
      onSaved();
    } catch (error) {
      setNotice(message(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="divide-y divide-border">
      {notice && (
        <p role="status" className="pb-3 text-sm">
          {notice}
        </p>
      )}
      {!limits.length && (
        <p className="py-8 text-sm text-muted-foreground">No enabled providers on this Tot host.</p>
      )}
      {limits.map((p) => (
        <section key={p.instanceId} className="py-5 first:pt-0">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-medium">{p.label}</h3>
            {p.limits && (
              <span className="text-xs text-muted-foreground">
                Checked {timestamp(p.limits.checkedAt)}
              </span>
            )}
          </div>
          {!p.limits || !p.limits.windows.length ? (
            <p className="text-sm text-muted-foreground">
              {p.limits?.unavailable?.message ??
                (p.limits?.unavailable?.reason === "unsupported"
                  ? "This account does not report usage limits."
                  : "Limits have not been reported. Refresh to check again.")}
            </p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {p.limits.windows.map((w) => (
                <div key={w.id}>
                  <div className="mb-1.5 flex justify-between gap-3 text-sm">
                    <span>{w.label}</span>
                    <span className={cn("tabular-nums", w.usedPercent >= 95 && "text-destructive")}>
                      {Math.max(0, 100 - w.usedPercent).toFixed(0)}% left
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label={`${p.label}: ${w.label} used`}
                    aria-valuenow={w.usedPercent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="h-1.5 overflow-hidden rounded-full bg-muted"
                  >
                    <div
                      className={cn(
                        "h-full rounded-full bg-primary",
                        w.usedPercent >= 95 && "bg-destructive",
                      )}
                      style={{ width: `${w.usedPercent}%` }}
                    />
                  </div>
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {w.resetsAt ? `Resets ${timestamp(w.resetsAt)}` : "Reset time not reported"}
                  </p>
                </div>
              ))}
            </div>
          )}
          {!!p.limits?.resetCredits?.availableCount && p.resetCreditInput && (
            <div className="mt-3 text-xs">
              {choice === p.instanceId ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted p-3">
                  <span>Use one reset credit for {p.label}?</span>
                  <Button
                    size="sm"
                    disabled={saving}
                    onClick={() => void reset(p.resetCreditInput!)}
                  >
                    Confirm reset
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={saving}
                    onClick={() => setChoice(null)}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!rpc}
                  onClick={() => setChoice(p.instanceId)}
                >
                  Use reset credit ({p.limits.resetCredits.availableCount} available)
                </Button>
              )}
            </div>
          )}
          {p.limits?.unavailable?.reason === "probeFailed" && p.limits.windows.length > 0 && (
            <p className="mt-2 text-xs text-destructive">
              Latest check failed; these are the last reported limits.
            </p>
          )}
        </section>
      ))}
      <p className="pt-4 text-xs leading-relaxed text-muted-foreground">
        Limits are account snapshots, separate from recorded token usage. A passed reset time or an
        unavailable snapshot does not confirm that quota has refreshed.
      </p>
    </div>
  );
}

function ModelDetails({
  model,
  config,
  rpc,
  onSaved,
}: {
  model: Model;
  config: Config | null;
  rpc: ChatRpc;
  onSaved: () => void;
}) {
  const price = config?.settings.usagePriceOverrides?.[model.model];
  const [input, setInput] = useState(String(price?.inputCostPerMillionTokens ?? ""));
  const [output, setOutput] = useState(String(price?.outputCostPerMillionTokens ?? ""));
  const [cacheRead, setCacheRead] = useState(String(price?.cacheReadCostPerMillionTokens ?? ""));
  const [cacheWrite, setCacheWrite] = useState(String(price?.cacheWriteCostPerMillionTokens ?? ""));
  const [alias, setAlias] = useState(config?.settings.usageModelAliases?.[model.model] ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (patch: ChatMethods["server.updateSettings"]["input"]["patch"]) => {
    setSaving(true);
    setError(null);
    try {
      await rpc.request("server.updateSettings", { patch }, { mutation: true });
      onSaved();
    } catch (e) {
      setError(message(e));
    } finally {
      setSaving(false);
    }
  };
  const valid = (value: string) =>
    value.trim() !== "" && Number.isFinite(Number(value)) && Number(value) >= 0;
  const inputTotal = model.input + model.cacheRead + model.cacheWrite;
  return (
    <details className="border-b border-border py-3 last:border-0">
      <summary className="grid cursor-pointer grid-cols-[minmax(0,1fr)_5rem_5.5rem] items-center gap-3 text-sm marker:text-muted-foreground">
        <span className="truncate">
          <span className="font-medium">{model.model}</span>
          <span className="ml-2 text-xs text-muted-foreground">{model.provider}</span>
        </span>
        <span className="text-right tabular-nums">{usageCount(model.tokens)}</span>
        <span className="text-right tabular-nums">
          {model.unpriced >= model.records
            ? "Unpriced"
            : `${usageUsd(model.cost)}${model.unpriced ? "+" : ""}`}
        </span>
      </summary>
      <div className="pt-4 text-sm">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs sm:grid-cols-3">
          {[
            ["Input", model.input],
            ["Cache read", model.cacheRead],
            ["Cache creation", model.cacheWrite],
            ["Output", model.output],
            ["Reasoning (part of output)", model.reasoning],
            ["Records", model.records],
          ].map(([label, value]) => (
            <div key={String(label)} className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="tabular-nums">{usageCount(Number(value))}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-xs text-muted-foreground">
          {inputTotal
            ? `${Math.round((model.cacheRead / inputTotal) * 100)}% of input came from cache. `
            : ""}
          {model.unpriced
            ? `${model.unpriced} records have no price; estimated cost excludes those records.`
            : "Cost is estimated from recorded usage and available rates."}
        </p>
        {config && (
          <details className="mt-4">
            <summary className="cursor-pointer text-xs font-medium">
              Custom pricing and model mapping
            </summary>
            <div className="mt-3 space-y-3 rounded-lg bg-muted/40 p-3">
              <p className="text-xs text-muted-foreground">
                USD per million tokens. A custom rate changes estimates on this host, never your
                provider’s bill. Blank cache rates use the input rate.
              </p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ["Input", input, setInput],
                  ["Output", output, setOutput],
                  ["Cache read", cacheRead, setCacheRead],
                  ["Cache write", cacheWrite, setCacheWrite],
                ].map(([label, value, set]) => (
                  <label key={String(label)} className="space-y-1 text-xs">
                    <span>{String(label)}</span>
                    <Input
                      type="number"
                      min="0"
                      step="any"
                      value={value as string}
                      onChange={(e) => (set as (value: string) => void)(e.target.value)}
                    />
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={
                    saving ||
                    !valid(input) ||
                    !valid(output) ||
                    (!!cacheRead && !valid(cacheRead)) ||
                    (!!cacheWrite && !valid(cacheWrite))
                  }
                  onClick={() =>
                    void save({
                      usagePriceOverrides: {
                        [model.model]: {
                          inputCostPerMillionTokens: Number(input),
                          outputCostPerMillionTokens: Number(output),
                          ...(cacheRead
                            ? { cacheReadCostPerMillionTokens: Number(cacheRead) }
                            : {}),
                          ...(cacheWrite
                            ? { cacheWriteCostPerMillionTokens: Number(cacheWrite) }
                            : {}),
                        },
                      },
                    })
                  }
                >
                  Save price
                </Button>
                {price && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={saving}
                    onClick={() => void save({ usagePriceOverrides: { [model.model]: null } })}
                  >
                    Use automatic price
                  </Button>
                )}
              </div>
              <label className="block space-y-1 text-xs">
                <span>Map this model to a known pricing model</span>
                <Input
                  value={alias}
                  onChange={(e) => setAlias(e.target.value)}
                  placeholder="Exact model identifier"
                />
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={saving}
                onClick={() =>
                  void save({ usageModelAliases: { [model.model]: alias.trim() || null } })
                }
              >
                {alias.trim() ? "Save mapping" : "Remove mapping"}
              </Button>
            </div>
          </details>
        )}
        {error && (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}

export function UsageView({ rpc }: { rpc: ChatRpc | null }) {
  const [tab, setTab] = useState<"usage" | "limits">("usage");
  const [days, setDays] = useState("7");
  const [timeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const initialRange = useMemo(() => usageWindow(7, timeZone), [timeZone]);
  const [since, setSince] = useState(initialRange.sinceDay);
  const [until, setUntil] = useState(initialRange.untilDay);
  const [provider, setProvider] = useState("all");
  const [breakdown, setBreakdown] = useState<"models" | "providers" | "time">("models");
  const [metric, setMetric] = useState<"cost" | "tokens">("cost");
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limitsError, setLimitsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [ratesBusy, setRatesBusy] = useState(false);
  const generation = useRef(0);
  const range = useMemo(
    () =>
      days === "custom"
        ? { sinceDay: since, untilDay: until, timeZone, resolution: "day" as const }
        : usageWindow(Number(days), timeZone),
    [days, since, until, timeZone],
  );
  const load = useCallback(
    async (fresh = false, refreshLimits = false) => {
      if (!rpc) return;
      const turn = ++generation.current;
      setLoading(true);
      setError(null);
      setLimitsError(null);
      setSummary(null);
      const [usageResult, limitsResult] = await Promise.allSettled([
        rpc.request("server.getUsageSummary", { ...range, awaitRefresh: fresh }),
        (async () => {
          if (refreshLimits) await rpc.request("server.refreshProviders", { fresh: true });
          return rpc.request("server.getConfig", {});
        })(),
      ]);
      if (turn !== generation.current) return;
      if (usageResult.status === "fulfilled") {
        if (compatibleUsage(usageResult.value.contractVersion)) setSummary(usageResult.value);
        else
          setError(
            "This host uses an incompatible usage format. Update the Tot client and host together.",
          );
      } else setError(message(usageResult.reason));
      if (limitsResult.status === "fulfilled")
        setConfig((current) => ({
          ...limitsResult.value,
          ...(current?.usageLimitSources ? { usageLimitSources: current.usageLimitSources } : {}),
        }));
      else setLimitsError(message(limitsResult.reason));
      setLoading(false);
    },
    [rpc, range],
  );
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);
  useEffect(() => {
    if (!rpc) return;
    let disposed = false;
    setConfig(null);
    const stream = rpc.subscribe("subscribeServerConfig", { usageLimitSources: true }, (event) => {
      if (disposed) return;
      if (event.type === "snapshot") setConfig(event.config);
      if (event.type === "providerStatuses")
        setConfig((current) =>
          current ? { ...current, providers: event.payload.providers } : current,
        );
      if (event.type === "settingsUpdated")
        setConfig((current) =>
          current ? { ...current, settings: event.payload.settings } : current,
        );
      if (event.type === "usageLimitSourcesUpdated")
        setConfig((current) =>
          current ? { ...current, usageLimitSources: event.payload.sources } : current,
        );
    });
    void stream.done.catch((error) => {
      if (!disposed) setLimitsError(message(error));
    });
    return () => {
      disposed = true;
      stream.cancel();
    };
  }, [rpc]);
  const totals = useMemo(
    () => (summary ? summarizeUsage(summary, provider) : null),
    [summary, provider],
  );
  const providers = useMemo(
    () =>
      [
        ...new Set([
          ...(summary?.buckets.map((b) => b.provider) ?? []),
          ...(summary?.sources.map((s) => s.fingerprint.provider) ?? []),
        ]),
      ].sort(),
    [summary],
  );
  const refreshRates = async () => {
    if (!rpc) return;
    setRatesBusy(true);
    try {
      await rpc.request("server.refreshUsageRates", {}, { mutation: true });
      await load(true);
    } catch (e) {
      setError(message(e));
    } finally {
      setRatesBusy(false);
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-3">
        <div aria-label="Usage view" className="mr-auto flex gap-1">
          {(["usage", "limits"] as const).map((value) => (
            <Button
              key={value}
              aria-pressed={tab === value}
              size="sm"
              variant={tab === value ? "secondary" : "ghost"}
              onClick={() => setTab(value)}
            >
              {value === "usage" ? "Usage" : "Provider limits"}
            </Button>
          ))}
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={!rpc || loading}
          onClick={() => void load(true, true)}
        >
          <RefreshCwIcon className={cn("size-3.5", loading && "motion-safe:animate-spin")} />
          Refresh
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-7">
        {!rpc && (
          <p className="text-sm text-muted-foreground">
            Connect to Tot to view this host’s usage and provider limits.
          </p>
        )}
        {tab === "limits" ? (
          <>
            {limitsError && (
              <p role="alert" className="mb-4 text-sm text-destructive">
                {limitsError}
              </p>
            )}
            {config ? (
              <Limits config={config} rpc={rpc} onSaved={() => void load(false, true)} />
            ) : (
              loading && (
                <p role="status" className="text-sm text-muted-foreground">
                  Reading provider limits…
                </p>
              )
            )}
          </>
        ) : (
          <>
            <div className="mb-5 flex flex-wrap items-center gap-2">
              <select
                aria-label="Usage period"
                className={control}
                value={days}
                onChange={(e) => setDays(e.target.value)}
              >
                <option value="1">Past 24 hours</option>
                <option value="7">Past 7 days</option>
                <option value="30">Past 30 days</option>
                <option value="90">Past 90 days</option>
                <option value="custom">Custom dates</option>
              </select>
              <select
                aria-label="Usage provider"
                className={control}
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
              >
                <option value="all">All providers</option>
                {providers.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <span className="ml-auto text-xs text-muted-foreground">{timeZone}</span>
              {days === "custom" && (
                <div className="flex w-full flex-wrap gap-2">
                  <Input
                    aria-label="Usage start date"
                    className="w-auto"
                    type="date"
                    value={since}
                    max={until}
                    onChange={(e) => setSince(e.target.value)}
                  />
                  <Input
                    aria-label="Usage end date"
                    className="w-auto"
                    type="date"
                    value={until}
                    min={since}
                    onChange={(e) => setUntil(e.target.value)}
                  />
                </div>
              )}
            </div>
            {error && (
              <p role="alert" className="mb-4 text-sm text-destructive">
                {error}
              </p>
            )}
            {loading && (
              <p role="status" className="py-8 text-sm text-muted-foreground">
                Reading recorded usage…
              </p>
            )}
            {summary && totals && (
              <>
                <dl className="grid grid-cols-2 gap-5 sm:grid-cols-4">
                  {[
                    [
                      "Estimated cost",
                      !totals.readable
                        ? "Unavailable"
                        : totals.records > 0 && totals.unpriced >= totals.records
                          ? "Unpriced"
                          : totals.unpriced
                            ? `${usageUsd(totals.cost)}+`
                            : usageUsd(totals.cost),
                    ],
                    ["Tokens", totals.readable ? usageCount(totals.tokens) : "—"],
                    ["Sessions", totals.readable ? usageCount(totals.sessions) : "—"],
                    [
                      "Cache savings",
                      !totals.readable || (totals.records > 0 && totals.unpriced >= totals.records)
                        ? "Unavailable"
                        : usageUsd(totals.savings),
                    ],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt className="text-xs text-muted-foreground">{label}</dt>
                      <dd className="mt-1 text-xl font-medium tabular-nums">{value}</dd>
                    </div>
                  ))}
                </dl>
                {totals.unpriced > 0 && (
                  <p className="mt-3 text-xs text-muted-foreground">
                    {totals.unpriced} records have no price. Estimated cost includes only priced
                    records.
                  </p>
                )}
                <div className="mt-6 flex gap-1" aria-label="Chart metric">
                  {(["cost", "tokens"] as const).map((value) => (
                    <Button
                      key={value}
                      size="sm"
                      variant={metric === value ? "secondary" : "ghost"}
                      aria-pressed={metric === value}
                      onClick={() => setMetric(value)}
                    >
                      {value === "cost" ? "Cost" : "Tokens"}
                    </Button>
                  ))}
                </div>
                {totals.records > 0 && (metric === "tokens" || totals.unpriced < totals.records) ? (
                  <UsageChart periods={totals.periods} metric={metric} />
                ) : (
                  <p className="py-10 text-center text-sm text-muted-foreground">
                    {totals.records > 0
                      ? "These records have no price. Switch to Tokens to see their usage."
                      : "No recorded usage in this period."}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-xs">
                  {providers.map((p) => {
                    const found = summary.buckets.filter((b) => b.provider === p);
                    return (
                      <button
                        key={p}
                        className="rounded text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                        onClick={() => setProvider(p)}
                      >
                        {p} ·{" "}
                        {usageCount(
                          found.reduce(
                            (n, b) =>
                              n +
                              b.totals.uncachedInputTokens +
                              b.totals.cachedInputTokens +
                              b.totals.cacheCreationTokens +
                              b.totals.outputTokens,
                            0,
                          ),
                        )}{" "}
                        tokens
                      </button>
                    );
                  })}
                </div>
                <div className="mt-7 flex gap-1" aria-label="Usage breakdown">
                  {(["models", "providers", "time"] as const).map((value) => (
                    <Button
                      key={value}
                      size="sm"
                      variant={breakdown === value ? "secondary" : "ghost"}
                      aria-pressed={breakdown === value}
                      onClick={() => setBreakdown(value)}
                    >
                      {value === "models"
                        ? "Models"
                        : value === "providers"
                          ? "Providers"
                          : "By time"}
                    </Button>
                  ))}
                </div>
                <div className="mt-7 grid grid-cols-[minmax(0,1fr)_5rem_5.5rem] gap-3 border-b border-border pb-2 text-xs text-muted-foreground">
                  <span>
                    {breakdown === "models"
                      ? "Model"
                      : breakdown === "providers"
                        ? "Provider"
                        : "Time"}
                  </span>
                  <span className="text-right">Tokens</span>
                  <span className="text-right">Estimated cost</span>
                </div>
                {rpc &&
                  breakdown === "models" &&
                  totals.models.map((m) => (
                    <ModelDetails
                      key={`${m.provider}:${m.model}:${JSON.stringify(config?.settings.usagePriceOverrides?.[m.model])}:${config?.settings.usageModelAliases?.[m.model] ?? ""}`}
                      model={m}
                      config={config}
                      rpc={rpc}
                      onSaved={() => void load(true)}
                    />
                  ))}
                {breakdown === "providers" &&
                  providers
                    .filter((p) => provider === "all" || p === provider)
                    .map((p) => {
                      const totals = summarizeUsage(summary, p);
                      return (
                        <button
                          key={p}
                          className="grid w-full grid-cols-[minmax(0,1fr)_5rem_5.5rem] gap-3 border-b border-border py-3 text-left text-sm hover:bg-muted/40"
                          onClick={() => {
                            setProvider(p);
                            setBreakdown("models");
                          }}
                        >
                          <span>{p}</span>
                          <span className="text-right tabular-nums">
                            {usageCount(totals.tokens)}
                          </span>
                          <span className="text-right tabular-nums">
                            {totals.records > 0 && totals.unpriced >= totals.records
                              ? "Unpriced"
                              : `${usageUsd(totals.cost)}${totals.unpriced ? "+" : ""}`}
                          </span>
                        </button>
                      );
                    })}
                {breakdown === "time" &&
                  totals.periods.map((p) => (
                    <div
                      key={p.time}
                      className="grid grid-cols-[minmax(0,1fr)_5rem_5.5rem] gap-3 border-b border-border py-3 text-sm"
                    >
                      <span>{p.time.length > 10 ? timestamp(p.time) : p.time}</span>
                      <span className="text-right tabular-nums">{usageCount(p.tokens)}</span>
                      <span className="text-right tabular-nums">
                        {p.tokens > 0 && totals.unpriced >= totals.records
                          ? "Unpriced"
                          : usageUsd(p.cost)}
                      </span>
                    </div>
                  ))}
                <details className="mt-6 border-t border-border pt-4 text-xs">
                  <summary className="cursor-pointer text-muted-foreground">
                    Sources and pricing
                  </summary>
                  <div className="mt-3 space-y-3">
                    {totals.sources.map((s, i) => (
                      <div key={i}>
                        <span className="font-medium">{s.fingerprint.provider}</span>
                        <span className="ml-2 text-muted-foreground">
                          {s.status}
                          {s.refreshing ? " · updating" : ""} · {s.scannedFiles} files
                        </span>
                        {s.message && <p className="mt-1 text-muted-foreground">{s.message}</p>}
                      </div>
                    ))}
                    <p className="text-muted-foreground">
                      Pricing: {summary.pricing.status} · {summary.pricing.knownModels} known models
                      {summary.pricing.fetchedAt
                        ? ` · checked ${timestamp(summary.pricing.fetchedAt)}`
                        : ""}
                    </p>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={ratesBusy}
                      onClick={() => void refreshRates()}
                    >
                      Refresh pricing
                    </Button>
                    <p className="text-muted-foreground">
                      Read {timestamp(summary.readAt)}. Local transcript estimates can include
                      activity from other apps using these provider profiles. Partial or unavailable
                      sources are not evidence of zero use. This is not a provider invoice.
                    </p>
                  </div>
                </details>
                {totals.sources.some(
                  (s) => s.status === "partial" || s.status === "failed" || s.refreshing,
                ) && (
                  <p className="mt-3 text-xs text-destructive">
                    Some sources are incomplete or updating. Open Sources and pricing for details.
                  </p>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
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
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(52rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
        <div className="border-b border-border px-5 py-4">
          <DialogTitle className="flex items-center gap-2 text-base">
            <ChartLineIcon className="size-4" />
            Usage
          </DialogTitle>
          <DialogDescription className="mt-1 text-xs">
            Recorded usage, estimated cost and provider limits on this Tot host.
          </DialogDescription>
        </div>
        {open && (
          <UsageView
            key={session?.environmentId ?? "disconnected"}
            rpc={session?.thread.rpc ?? null}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
