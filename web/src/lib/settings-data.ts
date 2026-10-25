import { useEffect, useSyncExternalStore } from "react";
import { getJson } from "@/lib/api";
import { companionArt } from "@/lib/companion";

/**
 * Settings reads that are not part of the live state feed. They load once when the app starts and
 * stay cached, so opening Settings or switching its pages renders final content, as in T3.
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
  const request = (loaders[key]?.() ?? getJson<T>(key))
    .then((value) => {
      cache.set(key, value);
      for (const listener of listeners) listener();
      return value as T;
    })
    .finally(() => inFlight.delete(key));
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

/** Warm every Settings source and decode the companion art before the dialog is first opened. */
export function prefetchSettings() {
  for (const key of [...Object.values(settingsSources), PUSH_SUBSCRIPTION])
    void loadSetting(key).catch(() => {});
  for (const { src } of Object.values(companionArt)) {
    const image = new Image();
    image.decoding = "async";
    image.src = src;
    void image.decode().catch(() => {});
  }
}
