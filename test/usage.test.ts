import test from "node:test";
import assert from "node:assert/strict";
import {
  compatibleUsage,
  summarizeUsage,
  usageTokens,
  usageWindow,
  usageLimits,
  type UsageSummary,
} from "../src/shared/usage.ts";
import { usageVisualSnapshot, usageVisualView } from "../native-viewers/src/lib/chat/usage-visual.ts";
import { readUsage } from "../src/chat/usage.ts";

const bucket = {
  day: "2026-11-16",
  provider: "codex",
  model: "model",
  totals: {
    uncachedInputTokens: 100,
    cachedInputTokens: 50,
    cacheCreationTokens: 10,
    outputTokens: 40,
    reasoningTokens: 25,
  },
  costUsd: 1.5,
  cacheSavingsUsd: 0.5,
  costSource: "modelPriced",
  records: 2,
  unpricedRecords: 1,
  sessions: 1,
} as const;
const summary = {
  contractVersion: 6,
  readAt: "2026-11-17T00:00:00Z",
  timeZone: "America/Phoenix",
  sinceDay: "2026-11-15",
  untilDay: "2026-11-17",
  buckets: [bucket, { ...bucket, day: "2026-11-17" }],
  pricing: { status: "cached", source: "fixture", fetchedAt: null, knownModels: 1 },
  scanDurationMs: 1,
  sources: [
    {
      fingerprint: {
        hostId: "fixture",
        provider: "codex",
        resolvedHomePath: "/private/not-for-model",
        volumeId: "fixture",
      },
      status: "ok",
      scannedFiles: 1,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: 1,
      message: null,
    },
  ],
} satisfies UsageSummary;
const config = {
  providers: [
    {
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      usageLimits: {
        checkedAt: "2026-11-17T00:00:00Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "Five hours",
            usedPercent: 100,
            resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
          },
        ],
      },
    },
  ],
};

test("usage aggregation follows T3 token and session semantics, preserving calendar gaps", () => {
  assert.equal(usageTokens(bucket), 200, "reasoning is already included in output");
  const totals = summarizeUsage(summary);
  assert.equal(totals.tokens, 400);
  assert.equal(totals.sessions, 1, "daily buckets do not duplicate session counts");
  assert.equal(totals.unpriced, 2);
  assert.equal(totals.cost, 3);
  assert.equal(totals.models[0]?.reasoning, 50);
  assert.deepEqual(
    totals.periods.map((p) => p.tokens),
    [0, 200, 200],
  );
  assert.equal(summarizeUsage(summary, "claude").tokens, 0);
});

test("nullable usage entries and unknown prices preserve known token counts", () => {
  const totals = summarizeUsage(
    {
      ...summary,
      buckets: [null, { ...bucket, costUsd: "NaN", cacheSavingsUsd: "Infinity" }, bucket],
      sources: [null, ...summary.sources],
    },
    "codex",
  );
  assert.equal(totals.tokens, 400);
  assert.equal(totals.sessions, 1);
  assert.equal(totals.cost, null);
  assert.equal(totals.savings, null);
  assert.equal(totals.models[0]?.cost, null);
  assert.equal(totals.periods.find((p) => p.time === bucket.day)?.cost, null);
  assert.equal(compatibleUsage("NaN"), false);
});

test("usage windows use the viewer's calendar and explicit 24-hour bounds across DST", () => {
  const now = Date.parse("2026-03-09T03:00:00Z");
  const weekly = usageWindow(7, "America/New_York", now);
  assert.equal(weekly.untilDay, "2026-03-08");
  assert.equal(weekly.sinceDay, "2026-03-02");
  const hourly = usageWindow(1, "America/New_York", now);
  assert.equal(Date.parse(hourly.untilTime!) - Date.parse(hourly.sinceTime!), 86400000);
  assert.equal(hourly.resolution, "hour");
});

function fixture(
  allUnpriced = false,
  initial = config,
  onRefresh?: (input: unknown) => typeof config,
) {
  let snapshot = initial;
  const calls: string[] = [];
  const rpc = {
    request: async (method: string, input: unknown, options?: any) => {
      calls.push(method);
      if (method === "server.getConfig") return structuredClone(snapshot);
      if (method === "server.refreshProviders") {
        snapshot = onRefresh?.(input) ?? snapshot;
        return { providers: snapshot.providers };
      }
      if (method === "server.getUsageSummary")
        return allUnpriced
          ? {
              ...summary,
              buckets: summary.buckets.map((b) => ({
                ...b,
                costUsd: 0,
                unpricedRecords: b.records,
              })),
            }
          : summary;
      if (method === "subscribeServerConfig") {
        options.onItem({ type: "usageLimitSourcesUpdated", payload: { sources: [] } });
        return new Promise((_resolve, reject) =>
          options.signal.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          }),
        );
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  return { chat: { rpc } as never, calls };
}

test("Tot's read-only usage tool exposes real reset evidence without transcript paths or account mutations", async () => {
  const f = fixture();
  const result = await readUsage(f.chat, { days: 7, timeZone: "America/Phoenix" }, () => {});
  const value = result.structuredContent as any;
  assert.equal(value.limits[0].limits.windows[0].usedPercent, 100);
  assert.equal(
    value.limits[0].limits.windows[0].resetsAt,
    config.providers[0]!.usageLimits.windows[0]!.resetsAt,
  );
  assert.equal(value.usage.tokens, 400);
  assert.doesNotMatch(JSON.stringify(value), /private\/not-for-model/);
  assert.deepEqual(f.calls, [
    "server.getConfig",
    "subscribeServerConfig",
    "server.getUsageSummary",
  ]);
  const unknown = await readUsage(fixture(true).chat, { days: 7 }, () => {});
  assert.equal((unknown.structuredContent as any).usage.estimatedCostUsd, null);
  assert.equal(
    usageLimits([{ ...config.providers[0], usageLimits: undefined }] as never)[0]?.limits,
    null,
  );
});

test("usage reads stop when their invocation changes and reject unsupported arguments", async () => {
  const f = fixture();
  let guards = 0;
  await assert.rejects(
    readUsage(f.chat, { days: 7 }, () => {
      if (++guards === 2) throw new Error("invocation changed");
    }),
    /invocation changed/,
  );
  assert.deepEqual(f.calls, ["server.getConfig"]);
  await assert.rejects(
    readUsage(f.chat, { days: "7" }, () => {}),
    /Choose days/,
  );
});

test("unavailable sources and incompatible usage versions are not treated as known totals", () => {
  const unavailable = summarizeUsage({
    ...summary,
    buckets: [],
    sources: summary.sources.map((s) => ({ ...s, status: "failed" as const })),
  });
  assert.equal(unavailable.readable, false);
  assert.equal(compatibleUsage(3), false);
  assert.equal(compatibleUsage(4), true);
  assert.equal(compatibleUsage(6), true);
  assert.equal(compatibleUsage(7), false);
});

test("a usage read the user asked to see carries its own limits snapshot, narrowed to named providers", async () => {
  const quiet = await readUsage(fixture().chat, {}, () => {});
  assert.equal((quiet.structuredContent as any).visual, undefined, "planning checks stay quiet");
  const shown = await readUsage(fixture().chat, { show: true, providers: ["Codex"] }, () => {});
  const value = shown.structuredContent as any;
  assert.equal(value.visual.kind, "usage-limits");
  assert.ok(Number.isFinite(Date.parse(value.visual.readAt)));
  assert.deepEqual(value.visual.drivers, ["codex"]);
  assert.equal(value.visual.providers[0].usageLimits.windows[0].usedPercent, 100);
  assert.match(value.guidance, /Do not restate per-window percentages/);
  assert.deepEqual(
    JSON.parse(shown.content![0]!.text!).visual,
    JSON.parse(JSON.stringify(value.visual)),
    "text-only providers keep the same snapshot",
  );
  const other = await readUsage(fixture().chat, { show: true, providers: ["grok"] }, () => {});
  assert.deepEqual((other.structuredContent as any).limits, []);
  assert.deepEqual((other.structuredContent as any).visual.providers, []);
  assert.deepEqual((other.structuredContent as any).unmatchedProviders, ["grok"]);
  await assert.rejects(
    readUsage(fixture().chat, { show: "yes" }, () => {}),
    /show and refresh as booleans/,
  );
  await assert.rejects(
    readUsage(fixture().chat, { providers: "codex" }, () => {}),
    /driver names/,
  );
});

test("a Claude window past reset triggers a fresh scoped probe before answering", async () => {
  const old = structuredClone(config);
  const provider = old.providers[0]!;
  Object.assign(provider, {
    instanceId: "work-claude",
    driver: "claudeAgent",
    installed: true,
    auth: { status: "authenticated" },
  });
  const session = provider.usageLimits.windows[0]!;
  Object.assign(session, {
    label: "Session",
    resetsAt: new Date(Date.now() - 1000).toISOString(),
    usedPercent: 98,
  });
  provider.usageLimits.windows.push({
    ...session,
    id: "weekly",
    kind: "weekly",
    label: "Weekly",
    resetsAt: new Date(Date.now() + 86400000).toISOString(),
    usedPercent: 45,
  });
  const updated = structuredClone(old);
  Object.assign(updated.providers[0]!.usageLimits.windows[0]!, {
    usedPercent: 3,
    resetsAt: new Date(Date.now() + 3600000).toISOString(),
  });
  for (const fresh of [true, false]) {
    const f = fixture(false, old, (input) => {
      assert.deepEqual(input, { fresh: true, instanceId: "work-claude" });
      if (!fresh) throw new Error("quota service offline");
      return updated;
    });
    const result = await readUsage(f.chat, { providers: ["claude"] }, () => {});
    const value = result.structuredContent as any;
    assert.equal(f.calls.filter((call) => call === "server.refreshProviders").length, 1);
    assert.deepEqual(
      value.limits[0].limits.windows.map((w: any) => w.usedPercent),
      fresh ? [3, 45] : [45],
    );
    if (!fresh) {
      assert.deepEqual(value.limits[0].limits.awaitingPostResetReading, ["Session"]);
      assert.ok(value.refreshError);
    }
  }
  const f = fixture(false, old);
  const card = await readUsage(f.chat, { providers: ["claude"], show: true }, () => {});
  const view = usageVisualView(usageVisualSnapshot(card.structuredContent)!, Date.now());
  assert.deepEqual(
    view.pools[0]!.windows.map((w) => w.remainingPercent),
    [55],
  );
  assert.ok(view.notices.some((n) => n.message.includes("Session")));
});

test("a scoped Claude recheck waits for reset evidence even while usage stays at zero", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = structuredClone(config);
  const account = pending.providers[0]!;
  Object.assign(account, { instanceId: "claudeAgent", driver: "claudeAgent", auth: { status: "authenticated" } });
  Object.assign(account.usageLimits.windows[0]!, { id: "five_hour", usedPercent: 0, resetsAt: undefined });
  const confirmed = structuredClone(pending);
  const reset = new Date(Date.now() + 4 * 3600_000).toISOString();
  confirmed.providers[0]!.usageLimits.windows[0]!.resetsAt = reset;
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  for (const availableAt of [1, 2, 3, Infinity]) {
    let attempts = 0;
    const f = fixture(false, pending, (input) => {
      assert.deepEqual(input, { instanceId: "claudeAgent", fresh: true });
      return ++attempts >= availableAt ? confirmed : pending;
    });
    const result = readUsage(f.chat, { providers: ["claude"], refresh: true }, () => {});
    await flush();
    t.mock.timers.tick(4000);
    await flush();
    t.mock.timers.tick(8000);
    const value = (await result).structuredContent as any;
    assert.equal(attempts, Math.min(availableAt, 3));
    assert.equal(value.limits[0].limits.windows[0].resetsAt, availableAt === Infinity ? undefined : reset);
    assert.equal(Boolean(value.claudeWindowNotice), availableAt === Infinity);
  }
});
