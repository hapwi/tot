import type * as ProviderAdapter from "./ProviderAdapter.ts";
import { isTotCoordinatorRuntime } from "./runtimeInstructions.ts";

/**
 * Opens Tot's coordinator sessions on an adapter built without the user's global configuration
 * and every other session (project threads, workers) on the normal adapter.
 */
export function routeTotCoordinatorSessions(
  normal: ProviderAdapter.ProviderAdapterV2["Service"],
  coordinator: ProviderAdapter.ProviderAdapterV2["Service"] | undefined,
): ProviderAdapter.ProviderAdapterV2["Service"] {
  if (coordinator === undefined) return normal;
  return {
    ...normal,
    openSession: (session) =>
      isTotCoordinatorRuntime(session.runtimePolicy.cwd, session.threadId)
        ? coordinator.openSession(session)
        : normal.openSession(session),
  };
}
