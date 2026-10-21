import { useEffect, useState } from "react";
import type { UpdateState } from "../../../../desktop/updates.ts";
import { desktopBridge } from "@/lib/workbench-bridge";
import { Button } from "@/components/ui/button";

export function DesktopUpdateNotice() {
  const [state, setState] = useState<UpdateState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bridge = desktopBridge();
  useEffect(() => {
    if (!bridge?.updates) return;
    let alive = true;
    void bridge
      .updates("state")
      .then((next) => {
        if (alive) setState(next);
      })
      .catch(() => {});
    const unsubscribe = bridge.subscribeUpdates?.((next) => {
      setState(next);
      setError(null);
    });
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, [bridge]);
  if (!state || !["available", "downloading", "ready", "error"].includes(state.phase)) return null;
  const action =
    state.phase === "error"
      ? "check"
      : state.phase === "ready"
        ? "install"
        : state.mode === "automatic"
          ? "download"
          : "release";
  const label =
    state.phase === "error"
      ? "Try again"
      : state.phase === "ready"
        ? "Restart to update"
        : state.mode === "automatic"
          ? "Download update"
          : "Open download";
  return (
    <div
      className="flex shrink-0 items-center justify-between gap-3 border-b bg-muted/40 px-4 py-2 text-xs"
      role="status"
      aria-live="polite"
    >
      <span>
        {error ??
          state.error ??
          (state.phase === "downloading"
            ? `Downloading Tot app ${state.version} · ${state.progress ?? 0}%`
            : state.phase === "ready"
              ? `Tot app ${state.version} is ready.`
              : `Tot app ${state.version} is available.`)}
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={state.phase === "downloading"}
        onClick={() => {
          void bridge
            ?.updates?.(action)
            .then(setState)
            .catch((cause: unknown) =>
              setError(cause instanceof Error ? cause.message : "The update failed. Try again."),
            );
        }}
      >
        {state.phase === "downloading" ? "Downloading…" : label}
      </Button>
    </div>
  );
}
