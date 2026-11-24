import type { Agent } from "@/lib/api";
import { providerLabel } from "@/lib/provider-label";
import { selectedEffortLabel } from "../../../src/shared/reasoning-effort.ts";
import { useStoreSelector } from "@/state/selectors";

/** `options`, when given, is the displayed run or thread selection and wins over shell metadata. */
export function useThreadModel(
  identity: Pick<Agent, "providerInstanceId" | "driverKind" | "model" | "reasoning"> & {
    options?: unknown;
  },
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
  const advertised = provider?.models.find((item) => item.id === model);
  const reasoningLabel =
    identity.options === undefined
      ? identity.reasoning?.effort
        ? identity.reasoning.label
        : undefined
      : selectedEffortLabel(identity.options, advertised);
  const providerName =
    provider?.displayName ??
    (driverKind || providerInstanceId ? providerLabel(driverKind ?? providerInstanceId) : null);
  const modelName = advertised?.label ?? model;
  return {
    driverKind: driverKind ?? providerInstanceId,
    providerName,
    modelName,
    reasoningLabel,
    label: [providerName, modelName, reasoningLabel].filter(Boolean).join(" · "),
  };
}
