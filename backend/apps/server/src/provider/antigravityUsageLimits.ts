import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const Bucket = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  window: Schema.String,
  remaining_fraction: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  reset_time: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
});
const UsageResponse = Schema.Struct({
  status: Schema.Literal("SUCCESS"),
  command: Schema.Struct({
    name: Schema.Literal("usage"),
    data: Schema.Struct({
      groups: Schema.Array(
        Schema.Struct({
          name: Schema.NonEmptyString,
          buckets: Schema.Array(Schema.Unknown),
        }),
      ),
    }),
  }),
});

const decodeUsage = Schema.decodeUnknownOption(Schema.fromJsonString(UsageResponse));
const decodeBucket = Schema.decodeUnknownOption(Bucket);

export function antigravityCliQuotaWindows(stdout: string): ServerProviderUsageWindow[] {
  const usage = decodeUsage(stdout);
  if (Option.isNone(usage)) return [];
  const windows = new Map<string, ServerProviderUsageWindow>();
  for (const group of usage.value.command.data.groups) {
    for (const data of group.buckets) {
      const decoded = decodeBucket(data);
      if (Option.isNone(decoded) || decoded.value.disabled) continue;
      const bucket = decoded.value;
      const id = bucket.id.trim();
      if (!id) continue;
      const reset = bucket.reset_time && DateTime.make(bucket.reset_time);
      const resetsAt =
        reset && Option.isSome(reset) && DateTime.toEpochMillis(reset.value) > 0
          ? DateTime.formatIso(reset.value)
          : undefined;
      const family = id.startsWith("gemini-")
        ? "Gemini"
        : id.startsWith("3p-")
          ? "Claude & GPT (shared)"
          : group.name.trim();
      const weekly = bucket.window === "weekly";
      const session = bucket.window === "5h";
      windows.set(id, {
        id,
        label: `${family} · ${weekly ? "Weekly" : session ? "5-hour" : bucket.name.trim()}`,
        kind: weekly ? "weekly" : session ? "session" : "other",
        usedPercent: (1 - bucket.remaining_fraction) * 100,
        ...(weekly ? { windowDurationMins: 10_080 } : session ? { windowDurationMins: 300 } : {}),
        ...(resetsAt ? { resetsAt } : {}),
      });
    }
  }
  return [...windows.values()];
}

const CONNECTION_ENV = new Set([
  "PATH",
  "DBUS_SESSION_BUS_ADDRESS",
  "XDG_RUNTIME_DIR",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
]);

export const readAntigravityCliQuota = Effect.fn("readAntigravityCliQuota")(
  function* (executablePath: string, environment: NodeJS.ProcessEnv) {
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    // Both commands can use the OS keyring. An empty home keeps the CLI from
    // picking up a different login or auth method from its own default profile.
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "tot-antigravity-quota-" });
    const child = yield* spawner.spawn(
      ChildProcess.make(executablePath, ["usage", "--json"], {
        cwd: home,
        env: {
          ...Object.fromEntries(
            Object.entries(environment).filter(([key]) => CONNECTION_ENV.has(key.toUpperCase())),
          ),
          HOME: home,
          USERPROFILE: home,
          XDG_CONFIG_HOME: home,
          AGY_CLI_DISABLE_AUTO_UPDATE: "true",
        },
        extendEnv: false,
        shell: false,
        stdin: "ignore",
        stderr: "ignore",
      }),
    );
    const [stdout, exitCode] = yield* Effect.all(
      [collectUint8StreamText({ stream: child.stdout, maxBytes: 1_048_576 }), child.exitCode],
      { concurrency: "unbounded" },
    );
    return Number(exitCode) === 0 && !stdout.truncated && !stdout.invalidUtf8
      ? antigravityCliQuotaWindows(stdout.text)
      : [];
  },
  Effect.scoped,
  Effect.timeout("10 seconds"),
  Effect.orElseSucceed((): ServerProviderUsageWindow[] => []),
  Effect.flatMap((windows) =>
    DateTime.now.pipe(
      Effect.map((at) => {
        const checkedAt = DateTime.formatIso(at);
        return windows.length
          ? makeUsageLimits({ checkedAt, windows })
          : makeUnavailableUsageLimits({
              checkedAt,
              reason: "probeFailed",
              message:
                "Could not read Antigravity limits. The shared Google sign-in needs a working agy CLI 1.5.22 or later.",
            });
      }),
    ),
  ),
);
