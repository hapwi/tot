import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect, it } from "vite-plus/test";

import { antigravityCliQuotaWindows, readAntigravityCliQuota } from "./antigravityUsageLimits.ts";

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

it.skipIf(process.platform === "win32")("reads quota using only the selected profile token", async () => {
  const result = await Effect.runPromise(Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const folder = yield* fs.makeTempDirectoryScoped();
    const tokenPath = path.join(folder, "selected-token");
    const cli = path.join(folder, "agy");
    yield* fs.writeFileString(tokenPath, "fixture-profile-token");
    yield* fs.writeFileString(cli, [
      "#!/bin/sh",
      'test "$1 $2" = "usage --json" || exit 1',
      'test -n "$SSH_CONNECTION" && test "$AGY_ACP_FORCE_FILE_STORAGE" = 1 || exit 2',
      'test -z "$GOOGLE_APPLICATION_CREDENTIALS" || exit 3',
      'test "$(cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token")" = fixture-profile-token || exit 4',
      `printf '%s' '${reply({ id: "gemini-5h", name: "5-hour", window: "5h", remaining_fraction: 0.5 })}'`,
    ].join("\n"));
    yield* fs.chmod(cli, 0o700);
    return yield* readAntigravityCliQuota(cli, {
      PATH: process.env.PATH, GOOGLE_APPLICATION_CREDENTIALS: "/other-account.json",
    }, tokenPath);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)));
  expect(result.windows).toEqual([{
    id: "gemini-5h", label: "Gemini · 5-hour", kind: "session",
    usedPercent: 50, windowDurationMins: 300,
  }]);
});
