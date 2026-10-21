import { useEffect } from "react";
import { post } from "@/lib/api";

const HEARTBEAT_MS = 20000;

/**
 * Tells the Tot host whether this device is showing Tot right now, so a notification is not sent
 * to a screen the user is already looking at. A stale report expires on the host.
 */
export function usePushFocus(ready: boolean) {
  useEffect(() => {
    if (!ready) return;
    const visible = () => document.visibilityState === "visible" && document.hasFocus();
    const report = () => void post("/api/push/focus", { focused: visible() }).catch(() => {});
    report();
    const timer = window.setInterval(() => {
      if (visible()) report();
    }, HEARTBEAT_MS);
    document.addEventListener("visibilitychange", report);
    window.addEventListener("focus", report);
    window.addEventListener("blur", report);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", report);
      window.removeEventListener("focus", report);
      window.removeEventListener("blur", report);
    };
  }, [ready]);
}
