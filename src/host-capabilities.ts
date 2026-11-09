import type { T3ChatCoordinator } from "./chat/coordinator.ts";

/** Return model/option metadata, never executable paths, provider homes, env or credentials. */
export async function hostCapabilities(
  chat: T3ChatCoordinator,
  providerId: string | undefined,
  cursor: number,
  assertCurrent: () => void,
) {
  if (!Number.isSafeInteger(cursor) || cursor < 0)
    throw new Error("Use a nonnegative capability cursor.");
  const environmentId = chat.rpc.runtime().environmentId;
  const [catalog, config] = await Promise.all([
    chat.worker.call("orchestrator_capabilities"),
    chat.rpc.config(),
  ]);
  assertCurrent();
  if (
    chat.rpc.runtime().environmentId !== environmentId ||
    config.environment?.environmentId !== environmentId
  )
    throw new Error("The Tot capability environment changed. No other host was used.");
  const providers = catalog.providers.map((provider) => {
    const current = config.providers.find((row) => row.instanceId === provider.providerInstanceId);
    if (current && current.driver !== provider.driverKind)
      throw new Error(
        "The provider instance changed during capability discovery. Retry the read; no model was selected.",
      );
    return {
      providerInstanceId: provider.providerInstanceId,
      driverKind: provider.driverKind,
      displayName: provider.displayName,
      enabled: current?.enabled ?? false,
      installed: current?.installed ?? false,
      status: current?.status ?? "unknown",
      authStatus: current?.auth.status ?? "unknown",
      canRunChildTask: provider.canRunChildTask,
      constraints: provider.constraints,
      runtimeModes: provider.runtimeModes ?? [],
      modelCount: provider.models.length,
    };
  });
  if (providerId !== undefined) {
    const provider = catalog.providers.find((row) => row.providerInstanceId === providerId);
    if (!provider) throw new Error("Choose an exact providerId from this host's capabilities.");
    return {
      environmentId,
      provider: providers.find((row) => row.providerInstanceId === providerId),
      models: provider.models.slice(cursor, cursor + 5),
      nextCursor: cursor + 5 < provider.models.length ? cursor + 5 : null,
    };
  }
  return {
    environmentId,
    providers: providers.slice(cursor, cursor + 20),
    nextCursor: cursor + 20 < providers.length ? cursor + 20 : null,
  };
}
