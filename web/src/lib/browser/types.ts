import type { ChatMethods } from "../../../../src/shared/chat-contracts.ts";
export type BrowserTab = ChatMethods["preview.open"]["output"];
export type BrowserEvent = ChatMethods["subscribePreviewEvents"]["event"];
export type PreviewViewportSetting = NonNullable<BrowserTab["viewport"]>;
// Pinned T3 preview.ts stream close protocol; the model and viewer use the same backend.
export const PREVIEW_STREAM_HOST_SETUP_CLOSE_CODE = 4503;
export type PreviewStreamHostSetup = { need: "sandbox" | "libraries"; command: string };
export const browserKey = (environmentId: string, threadId: string, tabId: string) =>
  `t3:${encodeURIComponent(JSON.stringify([environmentId, threadId, tabId]))}`;
export const browserAddress = (tab: BrowserTab) =>
  tab.navStatus._tag === "Idle" ? "" : tab.navStatus.url;
export const browserTitle = (tab: BrowserTab) =>
  tab.navStatus._tag === "Idle" ? "New tab" : tab.navStatus.title || browserAddress(tab);

/** A host's loopback URL cannot be opened in a different device's external browser. */
export function externalBrowserAddress(address: string, clientOrigin: string) {
  try {
    const url = new URL(address),
      client = new URL(clientOrigin);
    const loopback = (hostname: string) => ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
    return /^https?:$/.test(url.protocol) && (!loopback(url.hostname) || loopback(client.hostname));
  } catch {
    return false;
  }
}
