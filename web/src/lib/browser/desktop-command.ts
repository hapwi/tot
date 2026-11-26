import type { DesktopBridge, DesktopSnapshot } from "../workbench-bridge.ts";

/** Reconcile this lifecycle error against native inventory, never by replaying the action. */
export function closedTabErrorRecovered(
  message: string,
  tabId: string | null,
  snapshot: DesktopSnapshot,
) {
  if (!message.includes("This preview tab has closed.")) return false;
  const tab = snapshot.tabs.find((tab) => tab.id === (tabId ?? snapshot.activeTabId));
  if (!tab) return tabId !== null;
  // A new native snapshot can confirm that the exact page recovered while an IPC rejection
  // was in flight. Loading, blank and failed pages do not establish recovery.
  return (
    tab.loading === false && tab.error === null && Boolean(tab.url) && tab.url !== "about:blank"
  );
}

/** A late reply from a retired page must not become the new page's error. Never replay commands. */
export async function desktopCommand(
  bridge: DesktopBridge,
  fn: (bridge: DesktopBridge) => Promise<DesktopSnapshot | void>,
  context: {
    tabId: string | null;
    accept: (snapshot: DesktopSnapshot) => void;
    isCurrent: () => boolean;
  },
): Promise<string | null | undefined> {
  try {
    const next = await fn(bridge);
    if (next) context.accept(next);
    return context.isCurrent() ? null : undefined;
  } catch (reason) {
    if (!context.isCurrent()) return;
    const message =
      (reason instanceof Error &&
        reason.message.replace(/^Error invoking remote method 'tot:desktop': (?:Error: )?/, "")) ||
      "The preview action failed.";
    if (message.includes("This preview tab has closed.")) {
      // Confirm closure from the native inventory; a failed read never hides the error.
      let fresh: DesktopSnapshot;
      try {
        fresh = await bridge.getState();
        context.accept(fresh);
      } catch {
        return message;
      }
      if (!context.isCurrent()) return;
      if (closedTabErrorRecovered(message, context.tabId, fresh)) return null;
    }
    return message;
  }
}
