import { limitsSnapshot, resetPassed, usageSnapshotAt } from "../shared/usage-limits.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { McpTool, McpResult } from "../shared/worker-mcp.ts";
import {
  compatibleUsage,
  limitsVisual,
  summarizeUsage,
  usageLimits,
  usageWindow,
  type UsageProvider,
} from "../shared/usage.ts";
export const usageTool: McpTool & { annotations: { readOnlyHint: true; destructiveHint: false } } =
  {
    name: "tot_usage",
    annotations: { readOnlyHint: true, destructiveHint: false },
    description:
      "Read this Tot host's provider limits, checked times and reset windows before planning work near an account limit. Showing limits or encountering an expired window requests a fresh provider reading. Set refresh:true for a recheck even when the saved window has time left. Set days (1,7,30,90) for recorded token use, estimated cost, sessions and per-model totals, using the user's IANA timeZone. Limits and transcript usage are different: token/cost totals do not establish remaining account quota, and missing or stale limits are unknown. Unpriced records are not free usage. This is read-only, never switches providers, grants retries, redeems credits, or overrides a stop or budget wait. Fresh native limit/reset evidence remains authoritative. Set show:true only when the user asks to see their limits or usage: the chat then renders this exact snapshot as a limits visual, so reply with the takeaway instead of restating each window. Planning checks omit show and stay quiet. providers narrows the result (and visual) to the drivers the user named, such as codex, claudeAgent, cursor, grok, opencode or antigravity; omit it for all providers.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        days: { type: "integer", enum: [1, 7, 30, 90] },
        timeZone: { type: "string" },
        show: { type: "boolean" },
        refresh: { type: "boolean" },
        providers: { type: "array", items: { type: "string" }, maxItems: 12 },
      },
    },
  };
export async function readUsageConfig(chat: T3ChatCoordinator, assertCurrent?: () => void) {
  const config = await chat.rpc.request("server.getConfig", {});
  assertCurrent?.();
  // Limit-source accounts are deliberately absent from snapshots; opt in to their stream.
  const controller = new AbortController();
  let finish!: () => void;
  const received = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const subscription = chat.rpc
    .request(
      "subscribeServerConfig",
      { usageLimitSources: true },
      {
        signal: controller.signal,
        onItem: (event) => {
          if (event.type === "usageLimitSourcesUpdated") {
            config.usageLimitSources = event.payload.sources;
            finish();
          }
          if (event.type === "providerStatuses") config.providers = event.payload.providers;
        },
      },
    )
    .catch(() => {
      finish();
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      received,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 1500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  void subscription;
  assertCurrent?.();
  return config;
}
// Immediately after a short Haiku turn Claude can report 0% both before and
// after it publishes the reset. Only the provider's timestamp establishes a window.
function pendingClaudeReset(provider: UsageProvider) {
  const limits = provider?.usageLimits;
  return provider?.driver === "claudeAgent" && provider.enabled &&
    provider.auth?.status === "authenticated" && !limits?.unavailable &&
    limits?.windows.some((w) => w?.id === "five_hour" && w.usedPercent === 0 && !w.resetsAt);
}

export async function readUsage(
  chat: T3ChatCoordinator,
  args: Record<string, unknown>,
  assertCurrent: () => void,
): Promise<McpResult> {
  assertCurrent();
  if (
    Object.keys(args).some(
      (key) => !["days", "timeZone", "show", "refresh", "providers"].includes(key),
    ) ||
    (args.show !== undefined && typeof args.show !== "boolean") ||
    (args.refresh !== undefined && typeof args.refresh !== "boolean") ||
    (args.providers !== undefined &&
      (!Array.isArray(args.providers) ||
        args.providers.length > 12 ||
        args.providers.some((value) => typeof value !== "string" || value.length > 40))) ||
    (args.days !== undefined &&
      (typeof args.days !== "number" || ![1, 7, 30, 90].includes(args.days))) ||
    (args.timeZone !== undefined &&
      (typeof args.timeZone !== "string" || args.timeZone.length > 80))
  )
    throw new Error(
      "Choose days 1, 7, 30 or 90 (or omit days for limits only), show and refresh as booleans and providers as driver names.",
    );
  const drivers = args.providers as string[] | undefined;
  const wanted = drivers?.length
    ? new Set(
        drivers.map((driver) =>
          driver.trim().toLowerCase() === "claude" ? "claudeagent" : driver.trim().toLowerCase(),
        ),
      )
    : null;
  const includes = (driver: string) => !wanted || wanted.has(driver.toLowerCase());
  const timeZone =
    typeof args.timeZone === "string"
      ? args.timeZone
      : Intl.DateTimeFormat().resolvedOptions().timeZone;
  let config = await readUsageConfig(chat, assertCurrent);
  const selectedLimits = usageLimits(config.providers, config.usageLimitSources).filter((entry) =>
    includes(entry.provider),
  );
  const now = Date.now();
  let refreshError: string | undefined;
  if (
    args.refresh === true ||
    args.show === true ||
    selectedLimits.some(({ limits }) => limits?.windows.some((w) => w && resetPassed(w, now)))
  ) {
    const refreshAll =
      !wanted ||
      config.usageLimitSources?.some((source) =>
        source?.accounts.some((account) => account && includes(account.driver)),
      );
    const targets = refreshAll
      ? [undefined]
      : config.providers.flatMap((provider) =>
          provider?.enabled && includes(provider.driver) ? [provider.instanceId] : [],
        );
    if (targets.length) {
      const results = await Promise.allSettled(
        targets.map((instanceId) =>
          chat.rpc.request("server.refreshProviders", {
            fresh: true,
            ...(instanceId ? { instanceId } : {}),
          }),
        ),
      );
      assertCurrent();
      if (results.some((result) => result.status === "rejected"))
        refreshError =
          "The host could not refresh all requested limits. Check the time of each reading.";
      config = await readUsageConfig(chat, assertCurrent);
      // Only a targeted recheck waits. Never delay the usage panel, invoke the
      // model again, or refresh other accounts while waiting for propagation.
      if (args.refresh === true && wanted?.size === 1 && wanted.has("claudeagent") &&
          !refreshError && targets.length === 1 && targets[0]) {
        const instanceId = targets[0];
        const account = () => config.providers.find((p) => p?.instanceId === instanceId);
        const first = account();
        if (first && pendingClaudeReset(first)) {
          for (const delay of [4_000, 8_000]) {
            await new Promise<void>((resolve) => setTimeout(resolve, delay));
            assertCurrent();
            try {
              await chat.rpc.request("server.refreshProviders", { instanceId, fresh: true }, { timeoutMs: 5_000 });
            } catch {
              refreshError = "Claude’s five-hour reset could not be rechecked.";
              break;
            }
            assertCurrent();
            config = await readUsageConfig(chat, assertCurrent);
            const next = account();
            if (!next?.enabled || next.auth?.status !== "authenticated" || next.driver !== first.driver || next.auth?.email !== first.auth?.email ||
                next.auth?.workspaceId !== first.auth?.workspaceId ||
                next.usageLimits?.credentialFingerprint !== first.usageLimits?.credentialFingerprint)
              throw new Error("The Claude account changed during the usage check. Check again.");
            if (!pendingClaudeReset(next)) break;
          }
        }
      }
    }
  }
  let usage;
  if (args.days !== undefined) {
    const range = usageWindow(Number(args.days), timeZone);
    const summary = await chat.rpc.request("server.getUsageSummary", range);
    assertCurrent();
    if (!compatibleUsage(summary.contractVersion))
      throw new Error(
        "This Tot host uses an incompatible usage format. Update the Tot client and host together.",
      );
    const totals = summarizeUsage(summary);
    usage = {
      readAt: summary.readAt,
      ...range,
      tokens: totals.tokens,
      estimatedCostUsd:
        !totals.readable || (totals.records > 0 && totals.unpriced >= totals.records)
          ? null
          : totals.cost,
      unpricedRecords: totals.unpriced,
      sessions: totals.sessions,
      models: totals.models,
      sources: totals.sources.map((source) => ({
        provider: source.fingerprint.provider,
        status: source.status,
        refreshing: source.refreshing,
        message: source.message,
      })),
      pricing: summary.pricing,
    };
  }
  const current = usageSnapshotAt(
    limitsSnapshot(config.providers, config.usageLimitSources),
    Date.now(),
  );
  const limits = usageLimits(current.providers, current.sources).filter((entry) =>
    includes(entry.provider),
  );
  const visual =
    args.show === true
      ? limitsVisual({ providers: current.providers, usageLimitSources: current.sources }, wanted)
      : undefined;
  const value = {
    limits,
    ...(refreshError ? { refreshError } : {}),
    ...(config.providers.some((p) => p && includes(p.driver) && pendingClaudeReset(p))
      ? { claudeWindowNotice: "Claude reported 0% without a five-hour reset time. The window is unconfirmed. Recheck usage later without sending another model request." }
      : {}),
    ...(usage ? { usage } : {}),
    ...(wanted
      ? {
          unmatchedProviders: [...wanted].filter(
            (driver) => !limits.some((entry) => entry.provider.toLowerCase() === driver),
          ),
        }
      : {}),
    ...(visual ? { visual } : {}),
    guidance: visual
      ? "The user now sees these limits as an inline visual with bars, resets, pace and stale or unavailable notices. Do not restate per-window percentages or reset times; answer in one or two sentences with only the takeaway or anything the visual cannot show. Missing windows or expired snapshots do not prove available quota."
      : "Use checkedAt/resetsAt from each reported limit. Missing windows or expired snapshots do not prove available quota. Transcript-derived cost is an estimate, not an account bill.",
  };
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
}
