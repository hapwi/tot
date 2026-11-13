import { getJson } from "./api.ts";
import { machineEpoch } from "./machines.ts";
import type { PluginDetail } from "../../../src/shared/provider-plugins.ts";

const details = new Map<string, Promise<PluginDetail>>();
export function clearPluginDetails() {
  details.clear();
}

export function loadPluginDetail(instanceId: string, pluginId: string, fresh = false) {
  const key = `${machineEpoch()}\u0000${instanceId}\u0000${pluginId}`;
  if (fresh) details.delete(key);
  let pending = details.get(key);
  if (!pending) {
    pending = getJson<PluginDetail>(
      `/api/provider-plugins/detail?instanceId=${encodeURIComponent(instanceId)}&id=${encodeURIComponent(pluginId)}${fresh ? "&refresh=1" : ""}`,
      { signal: AbortSignal.timeout(35_000) },
    ).catch((cause) => {
      if (cause instanceof Error && ["TimeoutError", "AbortError"].includes(cause.name))
        throw new Error(
          "Plugin details timed out. Retry or complete setup in the provider. Access is not verified.",
        );
      throw cause;
    });
    const current = pending;
    pending.then(
      (value) => {
        if (value.warning && details.get(key) === current) details.delete(key);
      },
      () => {
        if (details.get(key) === current) details.delete(key);
      },
    );
    details.set(key, pending);
  }
  return pending;
}

export const prefetchPluginDetail = (instanceId: string, pluginId: string) => {
  void loadPluginDetail(instanceId, pluginId).catch(() => {});
};
