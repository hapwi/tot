import { describe, expect, it } from "vite-plus/test";

import { antigravityCliQuotaWindows } from "./antigravityUsageLimits.ts";

const reply = (...buckets: unknown[]) =>
  JSON.stringify({
    status: "SUCCESS",
    num_turns: 0,
    usage: { total_tokens: 1234 },
    command: { name: "usage", data: { groups: [{ name: "Models", buckets }] } },
  });

describe("Antigravity CLI quota", () => {
  it("reads native quota windows and keeps an exhausted window with no reset time", () => {
    expect(
      antigravityCliQuotaWindows(
        reply(
          {
            id: "gemini-weekly",
            name: "Weekly Limit Remaining",
            window: "weekly",
            remaining_fraction: 0.75,
            reset_time: "2026-12-13T03:10:58Z",
          },
          {
            id: "3p-5h",
            name: "Five Hour Limit Remaining",
            window: "5h",
            remaining_fraction: 0,
            reset_time: "1970-01-01T00:00:00Z",
          },
        ),
      ),
    ).toEqual([
      {
        id: "gemini-weekly",
        label: "Gemini · Weekly",
        kind: "weekly",
        usedPercent: 25,
        windowDurationMins: 10_080,
        resetsAt: "2026-12-13T03:10:58.000Z",
      },
      {
        id: "3p-5h",
        label: "Claude & GPT (shared) · 5-hour",
        kind: "session",
        usedPercent: 100,
        windowDurationMins: 300,
      },
    ]);
  });

  it("does not infer allowance from token totals or from absent or invalid fractions", () => {
    const base = { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h" };
    expect(
      antigravityCliQuotaWindows(
        reply(
          base,
          { ...base, remaining_fraction: -0.1 },
          { ...base, remaining_fraction: 1.1 },
          { ...base, remaining_fraction: 0, disabled: true },
        ),
      ),
    ).toEqual([]);
    expect(antigravityCliQuotaWindows(reply().replace("SUCCESS", "ERROR"))).toEqual([]);
    expect(antigravityCliQuotaWindows("not JSON")).toEqual([]);
  });
});
