import { useEffect, useSyncExternalStore } from "react";
import { getJson } from "@/lib/api";
import { machineEpoch, subscribeMachines } from "@/lib/machines";

/**
 * Settings pages share reads and keep their last values for the selected host.
 */
export const settingsSources = {
  projects: "/api/projects",
  machines: "/api/machines",
  push: "/api/push",
  chat: "/api/chat/status",
} as const;

const cache = new Map<string, unknown>();
const inFlight = new Map<string, Promise<unknown>>();
const listeners = new Set<() => void>();

subscribeMachines(() => {
  cache.clear();
  inFlight.clear();
  for (const listener of listeners) listener();
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** This device's push subscription lives in the browser, not on the host. */
export const PUSH_SUBSCRIPTION = "push:subscription";

const loaders: Record<string, () => Promise<unknown>> = {
  [PUSH_SUBSCRIPTION]: async () => {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) return null;
    const registration = await navigator.serviceWorker.getRegistration("/");
    return (await registration?.pushManager.getSubscription()) ?? null;
  },
};

/** Fetches a source, sharing one request between callers, and publishes the answer. */
export function loadSetting<T>(key: string): Promise<T> {
  const running = inFlight.get(key);
  if (running) return running as Promise<T>;
  const epoch = machineEpoch();
  const request = (loaders[key]?.() ?? getJson<T>(key))
    .then((value) => {
      if (epoch !== machineEpoch()) return value as T;
      cache.set(key, value);
      for (const listener of listeners) listener();
      return value as T;
    })
    .finally(() => {
      if (epoch === machineEpoch()) inFlight.delete(key);
    });
  inFlight.set(key, request);
  return request;
}

/** The cached value, refreshed in the background when the reader mounts. */
export function useSetting<T>(key: string, onError?: (error: Error) => void) {
  const value = useSyncExternalStore(subscribe, () => cache.get(key) as T | undefined);
  useEffect(() => {
    void loadSetting(key).catch((error: Error) => onError?.(error));
    // onError is a reporting callback; a new identity must not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return value;
}
