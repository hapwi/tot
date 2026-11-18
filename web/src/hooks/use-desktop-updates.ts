import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { UpdateState } from "../../../desktop/updates.ts";
import { share } from "@/state/share";
import { desktopBridge } from "@/lib/workbench-bridge";

export type UpdateStep =
  | "check"
  | "download"
  | "release"
  | "install"
  | "downloading"
  | "installing";
export type UpdateAction = Exclude<UpdateStep, "downloading" | "installing"> | "host";

export const updateLabels: Record<UpdateStep, string> = {
  check: "Check for updates",
  download: "Download update",
  release: "Open download",
  install: "Install and restart",
  downloading: "Downloading…",
  installing: "Installing…",
};

/** What an install in progress is doing, in the user's terms. */
export const installStageLabels = {
  saving: "Saving your work",
  preparing: "Preparing the update",
  restarting: "Restarting Tot",
} as const;

/** The one action the header offers, or null when nothing is waiting on the user. */
export function updateStep(state: UpdateState | null): UpdateStep | null {
  if (!state) return null;
  const automatic = state.mode === "automatic";
  if (state.phase === "available") return automatic ? "download" : "release";
  if (state.phase === "downloading") return "downloading";
  if (state.phase === "ready") return state.installStage ? "installing" : "install";
  if (state.phase === "error" && automatic) {
    if (state.errorContext === "check") return "check";
    if (state.errorContext === "download") return "download";
    if (state.errorContext === "install") return "install";
  }
  return null;
}

/**
 * The action both the header and Settings present. A pending host update comes first because
 * installing this app waits for the host; while it runs, nothing else may start.
 */
export function updateControl(state: UpdateState): {
  action: UpdateAction | null;
  label: string;
} {
  const host = state.hostUpdate;
  if (host)
    return host.phase === "waiting"
      ? { action: null, label: "Updating Tot…" }
      : { action: "host", label: host.phase === "error" ? "Retry Tot update" : "Update Tot" };
  if (state.phase === "checking") return { action: null, label: "Checking…" };
  const step = updateStep(state);
  if (step === "downloading") return { action: null, label: updateLabels.downloading };
  if (step === "installing")
    return { action: null, label: `${installStageLabels[state.installStage!]}…` };
  const label = state.phase === "error" ? "Try again" : updateLabels[step ?? "check"];
  return { action: step ?? "check", label };
}

// One action error for every surface, so a failure started from the header also shows in Settings.
let actionError: string | null = null;
const errorListeners = new Set<() => void>();
function setActionError(next: string | null) {
  if (actionError === next) return;
  actionError = next;
  for (const listener of errorListeners) listener();
}
function subscribeActionError(listener: () => void) {
  errorListeners.add(listener);
  return () => errorListeners.delete(listener);
}
const readActionError = () => actionError;

/** Desktop update state from the running app; the host's version never decides what this app offers. */
export function useDesktopUpdates() {
  const bridge = desktopBridge();
  const [state, setState] = useState<UpdateState | null>(null);
  const error = useSyncExternalStore(subscribeActionError, readActionError, readActionError);
  useEffect(() => {
    if (!bridge?.updates) return;
    let alive = true;
    let receivedEvent = false;
    void bridge.updates("state").then(
      (next) => {
        if (alive && !receivedEvent) setState((previous) => share(previous, next));
      },
      () => {},
    );
    const unsubscribe = bridge.subscribeUpdates?.((next) => {
      receivedEvent = true;
      setState((previous) => share(previous, next));
      setActionError(null);
    });
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, [bridge]);
  const run = useCallback(
    async (action: UpdateAction, expectedVersion?: string) => {
      try {
        setActionError(null);
        const next = await bridge!.updates!(action, expectedVersion);
        setState((previous) => share(previous, next));
      } catch (cause) {
        setActionError(cause instanceof Error ? cause.message : "The update failed. Try again.");
      }
    },
    [bridge],
  );
  return { supported: Boolean(bridge?.updates), state, error, run };
}
