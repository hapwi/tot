import type { Agent } from "@/lib/api";
import { providerLabel } from "@/lib/provider-label";
import { useStoreSelector } from "@/state/selectors";

export function useThreadModel(
  identity: Pick<Agent, "providerInstanceId" | "driverKind" | "model">,
  environmentId?: string | null,
) {
  const { providerInstanceId, model } = identity;
  const provider = useStoreSelector((state) => {
    const { coordinator, discovery, connection } = state.meta ?? {};
    for (const catalog of [coordinator?.composerCatalog, discovery]) {
      const catalogEnvironment = catalog?.environmentId ?? connection?.environmentId;
      if (environmentId && catalogEnvironment && environmentId !== catalogEnvironment) continue;
      const match = catalog?.providers.find(
        (item) => item.providerInstanceId === providerInstanceId,
      );
      if (match) return match;
    }
    return null;
  });
  const driverKind = provider?.driverKind ?? identity.driverKind;
  return {
    driverKind: driverKind ?? providerInstanceId,
    label: [
      provider?.displayName ??
        (driverKind || providerInstanceId ? providerLabel(driverKind ?? providerInstanceId) : null),
      provider?.models.find((item) => item.id === model)?.label ?? model,
    ]
      .filter(Boolean)
      .join(" · "),
  };
}
