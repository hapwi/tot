import test from "node:test";
import assert from "node:assert/strict";
import {
  collectLimitAccounts,
  collectLimitNotices,
  collectLimitPools,
  formatResetsIn,
  limitsSnapshot,
  paceRemainingPercent,
  phoneLimitSnapshot,
} from "../../Panels/model/usage-limits.ts";

const now = Date.parse("2026-11-17T12:00:00Z");
const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
const HOUR = 3_600_000;

const provider = (driver: string, usageLimits: unknown, extra: Record<string, unknown> = {}) =>
  ({
    instanceId: driver,
    driver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: `${driver}@example.com` },
    checkedAt: iso(0),
    models: [],
    usageLimits,
    ...extra,
  }) as never;

test("limits pool per provider with remaining share, pace and reset countdown", () => {
  const snapshot = limitsSnapshot(
    [
      provider("claudeAgent", {
        checkedAt: iso(-60_000),
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 0,
            resetsAt: iso(4.5 * HOUR),
            windowDurationMins: 300,
          },
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 51,
            resetsAt: iso(7.5 * HOUR),
            windowDurationMins: 10080,
          },
        ],
      }),
      provider("codex", {
        checkedAt: iso(-60_000),
        windows: [
          {
            id: "secondary",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 35,
            resetsAt: iso(24 * HOUR),
            windowDurationMins: 10080,
          },
        ],
        resetCredits: { availableCount: 3 },
      }),
      null,
    ],
    [],
  );
  const pools = collectLimitPools(collectLimitAccounts(snapshot), now);
  assert.deepEqual(
    pools.map((pool) => [pool.driver, pool.windows.map((w) => [w.label, w.remainingPercent])]),
    [
      [
        "claudeAgent",
        [
          ["Session", 100],
          ["Weekly", 49],
        ],
      ],
      ["codex", [["Weekly", 65]]],
    ],
  );
  const weekly = pools[0]!.windows[1]!.members[0]!.window;
  assert.equal(formatResetsIn(weekly, now), "7h 30m");
  assert.equal(paceRemainingPercent(weekly, now), 4);
  assert.equal(pools[0]!.windows[1]!.pace, "under");
  assert.equal(pools[1]!.accounts[0]!.limits.resetCredits?.availableCount, 3);
});

test("absence, failures and passed resets are reported honestly, never as 0% or 100%", () => {
  const snapshot = limitsSnapshot(
    [
      provider("grok", undefined),
      provider("cursor", {
        checkedAt: iso(-2 * HOUR),
        windows: [
          {
            id: "totalPercentUsed",
            kind: "monthly",
            label: "Monthly",
            usedPercent: 40,
            resetsAt: iso(-HOUR),
            windowDurationMins: 43200,
          },
        ],
        unavailable: { reason: "probeFailed", message: "Cursor timed out." },
      }),
      provider("pi", {
        checkedAt: iso(0),
        windows: [],
        unavailable: { reason: "unsupported" },
      }),
      provider("opencode", { checkedAt: iso(0), windows: [] }, { enabled: false }),
    ],
    [
      {
        id: "hub",
        kind: "cliproxy",
        label: "Hub",
        checkedAt: iso(0),
        accounts: [],
        error: "Bad key.",
      },
    ] as never,
  );
  const accounts = collectLimitAccounts(snapshot);
  assert.deepEqual(
    accounts.map((a) => [a.driver, a.stale]),
    [["cursor", true]],
  );
  const window = accounts[0]!.limits.windows[0]!;
  assert.equal(formatResetsIn(window, now), "reset due");
  assert.equal(paceRemainingPercent(window, now), null);
  assert.equal(collectLimitPools(accounts, now)[0]!.windows[0]!.remainingPercent, 60);
  const notices = collectLimitNotices(snapshot).map((n) => `${n.subject}: ${n.message}`);
  assert.equal(notices[0], "grok: Limits not reported yet.");
  assert.match(notices[1]!, /^cursor: Cursor timed out\. Showing limits last read/);
  assert.equal(notices[2], "pi: This account doesn’t report quota limits.");
  assert.equal(notices[3], "Hub: Bad key.");
  assert.equal(notices.length, 4);
});

test("a hub account for the same login merges into the native account and keeps hub redemption", () => {
  const snapshot = limitsSnapshot(
    [
      provider("codex", {
        checkedAt: iso(-HOUR),
        windows: [{ id: "primary", kind: "session", label: "Session", usedPercent: 10 }],
      }),
    ],
    [
      {
        id: "hub",
        kind: "cliproxy",
        label: "Hub",
        checkedAt: iso(0),
        accounts: [
          {
            id: "codex.json",
            driver: "codex",
            email: "CODEX@example.com",
            usageLimits: {
              checkedAt: iso(0),
              windows: [
                {
                  id: "primary",
                  kind: "session",
                  label: "Session",
                  usedPercent: 30,
                },
              ],
              resetCredits: { availableCount: 1, nextCreditId: "c1" },
            },
          },
        ],
      },
    ] as never,
  );
  const [account, ...rest] = collectLimitAccounts(snapshot);
  assert.equal(rest.length, 0);
  assert.equal(account!.limits.windows[0]!.usedPercent, 30);
  assert.deepEqual(account!.redeem, {
    sourceId: "hub",
    accountId: "codex.json",
    creditId: "c1",
  });
});

test("the displayed reset balance and exact credit stay paired with the newest source", () => {
  const hub = (id: string, checkedAt: string, count: number, windows = true) => ({
    id,
    kind: "cliproxy",
    label: id,
    checkedAt,
    accounts: [
      {
        id: "login",
        driver: "codex",
        email: "login@example.test",
        usageLimits: {
          checkedAt,
          windows: windows
            ? [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 50 }]
            : [],
          resetCredits: {
            availableCount: count,
            ...(count ? { nextCreditId: `${id}-credit` } : {}),
          },
        },
      },
    ],
  });
  const sources = [hub("new", iso(0), 1), hub("old", iso(-HOUR), 2)];
  const [withCredit] = collectLimitAccounts(limitsSnapshot([], sources as never));
  assert.equal(withCredit?.limits.resetCredits?.availableCount, 1);
  assert.equal(withCredit?.limits.resetCredits?.nextCreditId, "new-credit");
  assert.deepEqual(withCredit?.redeem, {
    sourceId: "new",
    accountId: "login",
    creditId: "new-credit",
  });
  const [afterUse] = collectLimitAccounts(
    limitsSnapshot([], [...sources, hub("new", iso(60_000), 0, false)] as never),
  );
  assert.equal(afterUse?.limits.resetCredits?.availableCount, 0);
  assert.equal(afterUse?.redeem, null);
});

test("Claude pools use reported plan capacity and keep past resets out of forecasts", () => {
  const claude = (tier: string, usedPercent: number, resetsAt: string) =>
    provider(
      "claudeAgent",
      {
        checkedAt: iso(-2 * HOUR),
        windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent, resetsAt }],
      },
      {
        instanceId: tier,
        auth: {
          status: "authenticated",
          email: `${tier}@example.test`,
          label: `Claude ${tier} Subscription`,
        },
      },
    );
  const snapshot = limitsSnapshot(
    [claude("Pro", 10, iso(-HOUR)), claude("Max 20x", 100, iso(HOUR))],
    [],
  );
  const window = collectLimitPools(collectLimitAccounts(snapshot), now)[0]!.windows[0]!;
  assert.equal(window.remainingPercent, 4);
  assert.deepEqual(
    window.resets.map((reset) => reset.at),
    [now + HOUR],
  );
});

test("usage keeps account probe notices and omits external portals", () => {
  const snapshot = limitsSnapshot(
    [
      provider("codex", {
        checkedAt: iso(0),
        windows: [],
        unavailable: { reason: "unsupported" },
        externalUsage: { label: "ChatGPT Usage", url: "https://example.test/usage" },
      }),
    ],
    [
      {
        id: "hub",
        kind: "cliproxy",
        label: "Test hub",
        checkedAt: iso(0),
        accounts: [
          {
            id: "login",
            email: "login@example.test",
            driver: "codex",
            usageLimits: {
              checkedAt: iso(0),
              windows: [],
              unavailable: { reason: "probeFailed", message: "Account probe failed." },
            },
          },
        ],
      },
    ] as never,
  );
  assert.deepEqual(collectLimitNotices(snapshot), [
    { driver: "codex", subject: "codex", message: "This account doesn’t report quota limits." },
    { driver: "codex", subject: "Test hub · login@example.test", message: "Account probe failed." },
  ]);
  assert.deepEqual(phoneLimitSnapshot([...snapshot.providers], [...snapshot.sources]).links, []);
});
