import { useEffect } from "react";
import { checkProviders, refreshProviders, useProviders } from "@/lib/provider-store";

const READ_MS = 30 * 60_000;
const FIRST_CHECK_MS = 8000;

/**
 * Keeps the selected Tot host's provider list current and asks it, rarely, to look for newer versions.
 * The host rate-limits the lookup itself, and nothing here installs anything.
 */
export function useProviderUpdateChecks() {
  const { epoch, snapshot } = useProviders();
  const checks = snapshot.phase === "ready" ? snapshot.view.updateChecks : true;
  const supported = snapshot.phase !== "unsupported" && snapshot.phase !== "unavailable";
  useEffect(() => {
    void refreshProviders();
    if (!supported) return;
    const check = () => {
      if (document.visibilityState === "visible" && checks)
        void checkProviders(true).catch(() => {});
    };
    const foreground = () => {
      if (document.visibilityState === "visible") {
        void refreshProviders();
        check();
      }
    };
    document.addEventListener("visibilitychange", foreground);
    window.addEventListener("online", foreground);
    const first = setTimeout(check, FIRST_CHECK_MS);
    const every = setInterval(() => {
      if (document.visibilityState === "visible") void refreshProviders();
      check();
    }, READ_MS);
    return () => {
      document.removeEventListener("visibilitychange", foreground);
      window.removeEventListener("online", foreground);
      clearTimeout(first);
      clearInterval(every);
    };
  }, [epoch, supported, checks]);
}
