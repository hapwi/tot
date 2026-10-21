import { useEffect, useState } from "react";
import { desktopBridge } from "@/lib/workbench-bridge";

declare const __TOT_CLIENT_VERSION__: string;

/** Desktop version comes from the running app, even when its UI is served by a newer host. */
export function useClientVersion() {
  const bridge = desktopBridge();
  const [appVersion, setAppVersion] = useState<string | null>(null);
  useEffect(() => {
    if (!bridge?.updates) return;
    let alive = true;
    void bridge.updates("state").then(
      (state) => {
        if (alive) setAppVersion(state.currentVersion);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [bridge]);
  return {
    label: bridge ? "App" : "Web app",
    version: bridge
      ? appVersion
      : typeof __TOT_CLIENT_VERSION__ === "string"
        ? __TOT_CLIENT_VERSION__
        : null,
  };
}
