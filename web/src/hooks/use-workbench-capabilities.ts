import { useCallback, useEffect, useState } from "react";

import { getJson } from "@/lib/api";
import type { WorkbenchCapabilities } from "@/lib/workbench-bridge";

export type CapabilityState =
  | { status: "loading" }
  | { status: "ready"; capabilities: WorkbenchCapabilities }
  // An older Tot service has no workbench routes; this is shown as such, never as empty data.
  | { status: "unavailable"; reason: string };

/** Read once per connection and again on the user's refresh. */
export function useWorkbenchCapabilities(connectionKey: string | null) {
  const [state, setState] = useState<{ key: string | null; value: CapabilityState }>({
    key: null,
    value: { status: "loading" },
  });
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    if (!connectionKey) return;
    let stale = false;
    getJson<WorkbenchCapabilities>("/api/workbench/capabilities").then(
      (capabilities) => {
        if (!stale) setState({ key: connectionKey, value: { status: "ready", capabilities } });
      },
      (error: unknown) => {
        if (!stale)
          setState({
            key: connectionKey,
            value: {
              status: "unavailable",
              reason: error instanceof Error ? error.message : "The request failed.",
            },
          });
      },
    );
    return () => {
      stale = true;
    };
  }, [connectionKey, reloads]);
  const refresh = useCallback(() => setReloads((count) => count + 1), []);
  const value: CapabilityState = !connectionKey
    ? { status: "unavailable", reason: "Connect T3 to inspect projects." }
    : state.key === connectionKey
      ? state.value
      : { status: "loading" };
  return { capabilities: value, refresh };
}
