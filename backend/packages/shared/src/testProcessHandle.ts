import * as Effect from "effect/Effect";
import { ChildProcessSpawner } from "effect/process";

// These fixtures model ordinary exits. Derive the status from the same
// deferred exit code so a waiting test cannot observe an early exit.
export function testProcessHandle(
  params: Omit<Parameters<typeof ChildProcessSpawner.makeHandle>[0], "exitStatus">,
) {
  return ChildProcessSpawner.makeHandle({
    ...params,
    exitStatus: Effect.map(params.exitCode, (code) => ({ _tag: "Exited" as const, code })),
  });
}

// Keep redacted values masked when inspecting test commands.
export function commandEnvironment(env: Record<string, unknown> | undefined) {
  return env && Object.fromEntries(
    Object.entries(env).map(([key, value]) => [key, value === undefined ? undefined : String(value)]),
  );
}
