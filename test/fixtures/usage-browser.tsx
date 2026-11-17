import { createRoot } from "react-dom/client";
import { UsageView } from "../../web/src/components/usage";
import { usageWindow } from "../../src/shared/usage";
import "../../web/src/index.css";
const range = usageWindow(7, "America/Phoenix");
const summary = {
  contractVersion: 6,
  readAt: "2026-11-17T08:00:00Z",
  ...range,
  buckets: [
    {
      day: range.untilDay,
      provider: "codex",
      model: "gpt-6.1-terra",
      totals: {
        uncachedInputTokens: 120000,
        cachedInputTokens: 80000,
        cacheCreationTokens: 0,
        outputTokens: 50000,
        reasoningTokens: 10000,
      },
      costUsd: 2.3,
      cacheSavingsUsd: 0.8,
      costSource: "modelPriced",
      records: 10,
      unpricedRecords: 0,
      sessions: 2,
    },
    {
      day: range.sinceDay,
      provider: "claude",
      model: "claude-opus-5-5",
      totals: {
        uncachedInputTokens: 80000,
        cachedInputTokens: 20000,
        cacheCreationTokens: 10000,
        outputTokens: 10000,
        reasoningTokens: 2000,
      },
      costUsd: 0,
      cacheSavingsUsd: 0,
      costSource: "unpriced",
      records: 4,
      unpricedRecords: 4,
      sessions: 1,
    },
  ],
  sources: ["codex", "claude"].map((provider) => ({
    fingerprint: {
      hostId: "Fixture",
      provider,
      resolvedHomePath: `/fixture/${provider}`,
      volumeId: "fixture",
    },
    status: "ok",
    scannedFiles: 2,
    skippedFiles: 0,
    malformedRecords: 0,
    distinctSessions: provider === "codex" ? 2 : 1,
    message: null,
  })),
  pricing: {
    status: "cached",
    source: "Fixture pricing",
    fetchedAt: "2026-11-17T07:00:00Z",
    knownModels: 20,
  },
  scanDurationMs: 12,
};
const config = {
  environment: { environmentId: "fixture" },
  settings: { usagePriceOverrides: {}, usageModelAliases: {} },
  providers: [
    {
      instanceId: "codex",
      driver: "codex",
      displayName: "Codex",
      enabled: true,
      usageLimits: {
        checkedAt: "2026-11-17T08:00:00Z",
        windows: [
          {
            id: "session",
            kind: "session",
            label: "Five hours",
            usedPercent: 75,
            resetsAt: "2026-11-17T10:00:00Z",
          },
        ],
      },
    },
    {
      instanceId: "claude",
      driver: "claudeAgent",
      displayName: "Claude",
      enabled: true,
      usageLimits: {
        checkedAt: "2026-11-17T08:00:00Z",
        windows: [
          {
            id: "session",
            kind: "session",
            label: "Five hours",
            usedPercent: 100,
            resetsAt: "2026-11-17T10:30:00Z",
          },
        ],
        resetCredits: { availableCount: 1 },
      },
    },
  ],
};
const calls: unknown[] = [];
Object.assign(window, { usageFixtureCalls: calls });
const rpc = {
  request: async (method: string, input: any) => {
    calls.push({ method, input });
    if (method === "server.getConfig") {
      if (new URLSearchParams(location.search).has("slowLimits")) return new Promise(() => {});
      return structuredClone(config);
    }
    if (method === "server.getUsageSummary") {
      if (input.awaitRefresh) await new Promise((resolve) => setTimeout(resolve, 1200));
      return { ...summary, sinceDay: input.sinceDay, untilDay: input.untilDay };
    }
    if (method === "server.updateSettings") {
      Object.assign(config.settings, input.patch);
      return config.settings;
    }
    if (method === "provider.consumeResetCredit") return { outcome: "reset" };
    if (method === "server.refreshProviders") return { providers: config.providers };
    if (method === "server.refreshUsageRates") return summary.pricing;
    throw new Error(`Unexpected fixture method: ${method}`);
  },
  subscribe: (_method: string, _input: unknown, onItem: (event: unknown) => void) => {
    const timer = setTimeout(() => onItem({ type: "snapshot", config }), 0);
    return { cancel: () => clearTimeout(timer), done: new Promise(() => {}) };
  },
};
document.documentElement.classList.add("dark");
createRoot(document.getElementById("root")!).render(
  <div className="mx-auto flex h-dvh w-full max-w-5xl flex-col bg-background text-foreground">
    <h1 className="border-b border-border px-5 py-4 text-base font-medium">Usage</h1>
    <UsageView rpc={rpc as never} />
  </div>,
);
