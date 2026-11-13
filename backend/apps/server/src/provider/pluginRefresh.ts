import type {
  OrchestrationV2ThreadProjection,
  ProviderRefreshPluginsInput,
  ProviderRefreshPluginsResult,
  ProviderSessionId,
} from "@t3tools/contracts";
import type { ProviderAdapterV2SessionRuntime } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

type Projection = Pick<OrchestrationV2ThreadProjection, "thread" | "providerThreads">;
type Runtime = Pick<ProviderAdapterV2SessionRuntime, "instanceId" | "refreshPlugins">;

export function refreshProviderPlugins<LookupError>(
  input: ProviderRefreshPluginsInput,
  projection: Projection,
  lookup: (id: ProviderSessionId) => Effect.Effect<Runtime | null, LookupError>,
): Effect.Effect<ProviderRefreshPluginsResult> {
  return Effect.gen(function* () {
    const providerThread = projection.providerThreads.find(
      (row) => row.id === projection.thread.activeProviderThreadId,
    );
    if (
      projection.thread.id !== input.threadId ||
      projection.thread.modelSelection.instanceId !== input.instanceId ||
      providerThread?.providerInstanceId !== input.instanceId ||
      !providerThread.providerSessionId
    )
      return {
        status: "unavailable" as const,
        message:
          "The selected provider has no attached session in this conversation. Send a message here, then retry. No new chat is required.",
      };
    const runtime = yield* lookup(providerThread.providerSessionId);
    if (!runtime || runtime.instanceId !== input.instanceId)
      return {
        status: "unavailable" as const,
        message:
          "This provider session is no longer running. Continue this conversation, then retry the refresh.",
      };
    if (!runtime.refreshPlugins)
      return {
        status: "unsupported" as const,
        message:
          "This provider does not expose a safe live plugin refresh. Complete setup in its native interface. Tool availability in this conversation is not confirmed.",
      };
    yield* runtime.refreshPlugins();
    return {
      status: "queued" as const,
      message:
        "Tool refresh queued for this conversation's next turn. No new chat is needed. Complete required setup, then send a read-only access check here. Authentication and tool access are not yet verified.",
    };
  }).pipe(
    Effect.timeout("20 seconds"),
    Effect.catch(() =>
      Effect.succeed({
        status: "unavailable" as const,
        message:
          "The provider could not confirm its tool refresh. Some changes may have applied. Check its setup and policy, then retry. No service access is confirmed.",
      }),
    ),
  );
}
