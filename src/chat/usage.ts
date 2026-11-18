import type { T3ChatCoordinator } from "./coordinator.ts";
import type { McpTool, McpResult } from "../shared/worker-mcp.ts";
import {
  compatibleUsage,
  limitsVisual,
  summarizeUsage,
  usageLimits,
  usageWindow,
} from "../shared/usage.ts";
export const usageTool: McpTool & { annotations: { readOnlyHint: true; destructiveHint: false } } = {
  name: "tot_usage",
  annotations: { readOnlyHint: true, destructiveHint: false },
  description:
    "Read this Tot host's provider limits, checked times and reset windows before planning work near an account limit. Defaults to current limit snapshots only. Set days (1,7,30,90) for recorded token use, estimated cost, sessions and per-model totals, using the user's IANA timeZone. Limits and transcript usage are different: token/cost totals do not establish remaining account quota, and missing or stale limits are unknown. Unpriced records are not free usage. This is read-only, never switches providers, grants retries, redeems credits, or overrides a stop or budget wait. Fresh native limit/reset evidence remains authoritative. Set show:true only when the user asks to see their limits or usage: the chat then renders this exact snapshot as a limits visual, so reply with the takeaway instead of restating each window. Planning checks omit show and stay quiet. providers narrows the result (and visual) to the drivers the user named, such as codex, claudeAgent, cursor, grok, opencode or antigravity; omit it for all providers.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      days: { type: "integer", enum: [1, 7, 30, 90] },
      timeZone: { type: "string" },
      show: { type: "boolean" },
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
export async function readUsage(
  chat: T3ChatCoordinator,
  args: Record<string, unknown>,
  assertCurrent: () => void,
): Promise<McpResult> {
  assertCurrent();
  if (
    Object.keys(args).some((key) => !["days", "timeZone", "show", "providers"].includes(key)) ||
    (args.show !== undefined && typeof args.show !== "boolean") ||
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
      "Choose days 1, 7, 30 or 90 (or omit days for limits only), show as a boolean and providers as driver names.",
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
  const config = await readUsageConfig(chat, assertCurrent);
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
  const limits = usageLimits(config.providers, config.usageLimitSources).filter((entry) =>
    includes(entry.provider),
  );
  const visual = args.show === true ? limitsVisual(config, wanted) : undefined;
  const value = {
    limits,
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
