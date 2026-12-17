import test from "node:test";
import assert from "node:assert/strict";
import {
  isUsageVisualItem,
  usageVisualSnapshot,
  usageVisualView,
} from "../native-viewers/src/lib/chat/usage-visual.ts";

const readAt = "2026-11-17T12:00:00.000Z";
const provider = (instanceId: string, usageLimits: unknown, extra: object = {}) => ({
  instanceId,
  driver: "codex",
  displayName: instanceId,
  enabled: true,
  installed: true,
  availability: "available",
  accentColor: null,
  auth: { status: "authenticated", email: `${instanceId}@example.com`, label: null },
  usageLimits,
  ...extra,
});
const visual = {
  kind: "usage-limits",
  readAt,
  providers: [
    provider("live", {
      checkedAt: readAt,
      windows: [
        {
          id: "primary",
          kind: "session",
          label: "5h",
          usedPercent: 40,
          resetsAt: "2026-11-17T14:00:00.000Z",
          windowDurationMins: 300,
        },
      ],
    }),
    provider("failed", {
      checkedAt: "2026-11-17T09:00:00.000Z",
      windows: [{ id: "primary", kind: "session", label: "5h", usedPercent: 90 }],
      unavailable: { reason: "probeFailed", message: "Could not read limits." },
    }),
    provider("unreported", null, { driver: "claudeAgent" }),
  ],
  sources: [],
};

test("only a completed usage read the user asked to see becomes a visual", () => {
  const item = {
    type: "dynamic_tool",
    toolName: "mcp__tot__tot_usage",
    status: "completed",
    input: { show: true },
  };
  assert.equal(isUsageVisualItem(item), true);
  assert.equal(isUsageVisualItem({ ...item, input: {} }), false, "planning checks stay quiet");
  assert.equal(isUsageVisualItem({ ...item, status: "running" }), false);
  assert.equal(isUsageVisualItem({ ...item, toolName: "tot_usage_other" }), false);
});

test("the snapshot is read from structured, MCP text or Claude text-block output", () => {
  const text = JSON.stringify({ limits: [], visual });
  assert.equal(usageVisualSnapshot({ structuredContent: { visual } })?.readAt, readAt);
  assert.equal(usageVisualSnapshot({ content: [{ type: "text", text }] })?.readAt, readAt);
  assert.equal(usageVisualSnapshot([{ type: "text", text }])?.readAt, readAt);
  assert.equal(usageVisualSnapshot({ visual: { ...visual, kind: "other" } }), undefined);
  assert.equal(usageVisualSnapshot("not json"), undefined);
});

test("a visual keeps its read-time bars and separates stale, unavailable and historical", () => {
  const snapshot = usageVisualSnapshot({ visual })!;
  const fresh = usageVisualView(snapshot, Date.parse(readAt) + 60_000);
  assert.equal(fresh.historical, false);
  const [pool] = fresh.pools;
  assert.equal(pool?.driver, "codex");
  // Both codex logins pool; the failed one keeps its last bars, marked stale.
  const failed = pool!.windows[0]!.members.find((m) => m.account.key === "failed")!;
  assert.equal(failed.account.stale, true);
  assert.equal(pool!.windows[0]!.remainingPercent, 35, "weighted like the Usage view");
  const messages = fresh.notices.map((notice) => `${notice.subject}: ${notice.message}`);
  assert.ok(
    messages.some((m) => m.startsWith("failed: Could not read limits. Showing limits last read")),
  );
  assert.ok(messages.includes("unreported: Limits not reported yet."));
  const later = usageVisualView(snapshot, Date.parse("2026-11-17T15:00:00.000Z"));
  assert.equal(later.resetSince, true);
  assert.equal(later.historical, true);
  assert.equal(later.pools[0]!.windows[0]!.remainingPercent, 35, "history is not recomputed");
});
