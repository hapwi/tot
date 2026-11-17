import type { T3ChatCoordinator } from "./coordinator.ts";
import type { McpTool, McpResult } from "../shared/worker-mcp.ts";
import { compatibleUsage, summarizeUsage, usageLimits, usageWindow } from "../shared/usage.ts";
export const usageTool: McpTool = {
  name: "tot_usage",
  annotations: { readOnlyHint: true, destructiveHint: false },
  description:
    "Read this Tot host's provider limits, checked times and reset windows before planning work near an account limit. Defaults to current limit snapshots only. Set days (1,7,30,90) for recorded token use, estimated cost, sessions and per-model totals, using the user's IANA timeZone. Limits and transcript usage are different: token/cost totals do not establish remaining account quota, and missing or stale limits are unknown. Unpriced records are not free usage. This is read-only, never switches providers, grants retries, redeems credits, or overrides a stop or budget wait. Fresh native limit/reset evidence remains authoritative.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: { days: { type: "integer", enum: [1, 7, 30, 90] }, timeZone: { type: "string" } },
  },
};
export async function readUsage(
  chat: T3ChatCoordinator,
  args: Record<string, unknown>,
  assertCurrent: () => void,
): Promise<McpResult> {
  assertCurrent();
  if (
    Object.keys(args).some((key) => !["days", "timeZone"].includes(key)) ||
    (args.days !== undefined &&
      (typeof args.days !== "number" || ![1, 7, 30, 90].includes(args.days))) ||
    (args.timeZone !== undefined &&
      (typeof args.timeZone !== "string" || args.timeZone.length > 80))
  )
    throw new Error("Choose days 1, 7, 30 or 90, or omit days for limits only.");
  const timeZone =
    typeof args.timeZone === "string"
      ? args.timeZone
      : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const config = await chat.rpc.request("server.getConfig", {});
  assertCurrent();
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
  assertCurrent();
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
  const value = {
    limits: usageLimits(config.providers, config.usageLimitSources),
    ...(usage ? { usage } : {}),
    guidance:
      "Use checkedAt/resetsAt from each reported limit. Missing windows or expired snapshots do not prove available quota. Transcript-derived cost is an estimate, not an account bill.",
  };
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
}
