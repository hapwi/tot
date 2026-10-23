import { useCallback, useEffect, useState } from "react";
import type { UpdateState } from "../../../desktop/updates.ts";
import { desktopBridge } from "@/lib/workbench-bridge";

export type UpdateStep = "check" | "download" | "release" | "install" | "downloading";

/** The one action the header offers, or null when nothing is waiting on the user. */
export function updateStep(state: UpdateState | null): UpdateStep | null {
  if (!state) return null;
  const automatic = state.mode === "automatic";
  if (state.phase === "available") return automatic ? "download" : "release";
  if (state.phase === "downloading") return "downloading";
  if (state.phase === "ready") return "install";
  if (state.phase === "error" && automatic) {
    if (state.errorContext === "check") return "check";
    if (state.errorContext === "download") return "download";
    if (state.errorContext === "install") return "install";
  }
  return null;
}

/** Desktop update state from the running app; the host's version never decides what this app offers. */
export function useDesktopUpdates() {
  const bridge = desktopBridge();
  const [state, setState] = useState<UpdateState | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!bridge?.updates) return;
    let alive = true;
    void bridge.updates("state").then(
      (next) => {
        if (alive) setState(next);
      },
      () => {},
    );
    const unsubscribe = bridge.subscribeUpdates?.((next) => {
      setState(next);
      setError(null);
    });
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, [bridge]);
  const run = useCallback(
    async (action: "check" | "download" | "install" | "release" | "host") => {
      try {
        setError(null);
        setState(await bridge!.updates!(action));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "The update failed. Try again.");
      }
    },
    [bridge],
  );
  return { supported: Boolean(bridge?.updates), state, error, run };
}
