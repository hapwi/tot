import { useEffect } from "react";

import { useTotStore } from "@/state/tot-store";

const SAFETY_MS = 30_000;
const LEGACY_MS = 5_000;

/**
 * Keeps the T3 agents snapshot current. A service that publishes topics says when agents change, so
 * this only adds a slow, visible-only safety poll. An older service without topics keeps the 5 s poll
 * and refreshes when the work list changes. Either way the store reconciles by thread and run, so an
 * unchanged read commits nothing.
 */
export function useAgentsPolling(enabled: boolean, topicFeed: boolean, refreshKey: string) {
  const store = useTotStore();
  useEffect(() => {
    store.setAgentsEnabled(enabled);
    if (!enabled) {
      store.clearAgents();
      return;
    }
    void store.loadAgents();
    const refresh = () => {
      if (!document.hidden) void store.loadAgents();
    };
    const timer = setInterval(refresh, topicFeed ? SAFETY_MS : LEGACY_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      store.setAgentsEnabled(false);
    };
  }, [enabled, topicFeed, refreshKey, store]);
}
