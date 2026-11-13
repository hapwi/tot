import { it as test } from "@effect/vitest";
import assert from "node:assert/strict";
import * as Effect from "effect/Effect";
import { ProviderDriverKind } from "@t3tools/contracts";
import { ProviderAdapterProtocolError } from "@t3tools/provider-core/server/ProviderAdapter";
import { refreshProviderPlugins } from "./pluginRefresh.ts";

const input = { threadId: "existing-conversation", instanceId: "codex" } as Parameters<
  typeof refreshProviderPlugins
>[0];
const projection = {
  thread: {
    id: input.threadId,
    activeProviderThreadId: "current-provider-thread",
    modelSelection: { instanceId: "codex" },
  },
  providerThreads: [
    {
      id: "current-provider-thread",
      providerInstanceId: "codex",
      providerSessionId: "existing-provider-session",
    },
  ],
} as unknown as Parameters<typeof refreshProviderPlugins>[1];

test("plugin refresh reaches only the attached provider session and queues the existing conversation's next turn", async () => {
  const seen: string[] = [];
  const result = await Effect.runPromise(
    refreshProviderPlugins(input, projection, (id) => {
      seen.push(id);
      return Effect.succeed({
        instanceId: input.instanceId,
        refreshPlugins: () =>
          Effect.sync(() => {
            seen.push("refresh");
          }),
      });
    }),
  );
  assert.deepEqual(seen, ["existing-provider-session", "refresh"]);
  assert.equal(result.status, "queued");
  assert.match(result.message, /next turn.*No new chat/);
  assert.match(result.message, /not yet verified/);
});

test("mismatched conversations, instances and detached sessions never refresh another runtime", async () => {
  for (const changed of [
    { ...input, threadId: "other-conversation" },
    { ...input, instanceId: "other-provider" },
  ]) {
    const result = await Effect.runPromise(
      refreshProviderPlugins(changed as typeof input, projection, () => {
        throw new Error("wrong runtime lookup");
      }),
    );
    assert.equal(result.status, "unavailable");
  }
  const result = await Effect.runPromise(
    refreshProviderPlugins(input, { ...projection, providerThreads: [] }, () => {
      throw new Error("detached lookup");
    }),
  );
  assert.equal(result.status, "unavailable");
});

test("missing or unsupported runtime and refresh failure never imply tool readiness", async () => {
  for (const runtime of [null, { instanceId: input.instanceId }]) {
    const result = await Effect.runPromise(
      refreshProviderPlugins(input, projection, () => Effect.succeed(runtime)),
    );
    assert.equal(result.status, runtime ? "unsupported" : "unavailable");
  }
  const failed = await Effect.runPromise(
    refreshProviderPlugins(input, projection, () =>
      Effect.succeed({
        instanceId: input.instanceId,
        refreshPlugins: () =>
          Effect.fail(
            new ProviderAdapterProtocolError({
              driver: ProviderDriverKind.make("codex"),
              detail: "fixture-secret",
            }),
          ),
      }),
    ),
  );
  assert.equal(failed.status, "unavailable");
  assert.doesNotMatch(failed.message, /fixture-secret/);
  assert.match(failed.message, /Some changes may have applied/);
});
