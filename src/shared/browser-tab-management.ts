import type { DesktopBrowserKey } from "./browser-transport.ts";

export type BrowserTabListing = {
  localTabId: string;
  url: string;
  selected?: boolean;
  binding?: { threadId: string; tabId: string };
};

export type NativeBrowserAction = "status" | "navigate" | "snapshot" | "wait_for" | "click" | "type" | "press" | "scroll" | "select";

export type BrowserTabRequest =
  | { operation: "list" }
  | {
      operation: "action";
      action: NativeBrowserAction;
      localTabId: string;
      binding: DesktopBrowserKey;
      input: Record<string, unknown>;
    }
  | { operation: "sign-in"; expectedUrl: string; revision: number; localTabId: string; binding: DesktopBrowserKey }
  | { operation: "reveal"; localTabId: string; binding: { threadId: string; tabId: string } }
  | {
      operation: "resize";
      localTabId: string;
      binding: { threadId: string; tabId: string };
      viewport: { width: number; height: number; presetId?: string } | null;
    }
  | {
      operation: "close";
      localTabId: string;
      expectedUrl: string;
      expectedOwner?: { threadId: string; tabId: string };
    }
  | {
      operation: "claim";
      localTabId: string;
      expectedUrl: string;
      previous: { threadId: string; tabId: string };
      target: { threadId: string; tabId: string };
    };

export type BrowserTabCommand = BrowserTabRequest & { type: "manage-tabs"; requestId: string };

export type BrowserTabReply =
  | { tabs: BrowserTabListing[]; ownedTabCleanup?: true }
  | { status: "closed" | "already-closed" }
  | { status: "claimed" }
  | { status: "revealed" }
  | { status: "resized"; viewport: { width: number; height: number } }
  | { status: "acted"; data: Record<string, unknown> }
  | { error: string };
