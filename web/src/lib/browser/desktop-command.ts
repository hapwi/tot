import type { DesktopBridge, DesktopSnapshot } from "../workbench-bridge.ts";

/** A late reply from a retired page must not become the new page's error. Never replay commands. */
export async function desktopCommand(
  bridge: DesktopBridge,
  fn: (bridge: DesktopBridge) => Promise<DesktopSnapshot | void>,
  context: {
    tabId: string | null;
    current: () => DesktopSnapshot | null;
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
    const message = reason instanceof Error && reason.message ? reason.message : "The preview action failed.";
    if (context.tabId && message.includes("This preview tab has closed.")) {
      // Confirm closure from the native inventory; a failed read never hides the error.
      try { context.accept(await bridge.getState()); }
      catch { return message; }
      if (!context.isCurrent()) return;
      if (!context.current()?.tabs.some(tab => tab.id === context.tabId)) return null;
    }
    return message;
  }
}
