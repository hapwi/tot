import { useEffect, useSyncExternalStore } from "react";
import { apiFetch, machineEpoch, subscribeMachines } from "@/lib/machines";
import { useStoreSelector } from "@/state/selectors";
import type { LivePage } from "../../../src/shared/live-page.ts";

const empty: LivePage[] = [];
const listeners = new Set<() => void>();
let cache: { host: number; pages: LivePage[]; verifiedAt: number } | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  const unsubscribe = subscribeMachines(listener);
  return () => {
    listeners.delete(listener);
    unsubscribe();
  };
}

function publish(host: number, pages: LivePage[]) {
  if (host !== machineEpoch()) return;
  const previous = cache?.host === host ? cache.pages : empty;
  const unchanged = previous.length === pages.length && pages.every((page, index) => {
    const old = previous[index]!;
    return old.url === page.url && old.name === page.name && old.projectId === page.projectId;
  });
  cache = { host, pages: unchanged ? previous : pages, verifiedAt: Date.now() };
  if (!unchanged) {
    for (const listener of listeners) listener();
  }
}

const maxUnverifiedAge = 30_000;

export function useLivePages() {
  return useSyncExternalStore(subscribe, () => cache?.host === machineEpoch() ? cache.pages : empty);
}

/** Refresh once per visible work area, independent of the lifetime of individual tabs. */
export function useLivePageRefresh(enabled: boolean, newTab: boolean) {
  const host = useSyncExternalStore(subscribeMachines, machineEpoch);
  const terminals = useStoreSelector((state) => enabled ? state.terminals : null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let busy = false;
    const load = async () => {
      if (busy || document.visibilityState !== "visible") return;
      clearTimeout(timer);
      busy = true;
      try {
        const response = await apiFetch("/api/workbench/live-pages", { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) publish(host, empty);
          else expire();
          return;
        }
        const pages: LivePage[] = await response.json();
        if (!controller.signal.aborted && Array.isArray(pages)) publish(host, pages);
      } catch {
        // A transient discovery failure is not evidence that a server stopped.
        if (!controller.signal.aborted) expire();
      } finally {
        busy = false;
        if (!controller.signal.aborted && document.visibilityState === "visible")
          timer = setTimeout(() => void load(), newTab ? 1500 : 6000);
      }
    };
    const resume = () => {
      clearTimeout(timer);
      if (document.visibilityState === "visible") void load();
    };
    function expire() {
      if (cache?.host === host && Date.now() - cache.verifiedAt > maxUnverifiedAge)
        publish(host, empty);
    }
    expire();
    document.addEventListener("visibilitychange", resume);
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [enabled, host, newTab, terminals]);
}
