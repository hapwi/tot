export type BrowserTabListing = {
  localTabId: string;
  url: string;
  selected?: boolean;
  binding?: { threadId: string; tabId: string };
};

export type BrowserTabRequest =
  | { operation: "list" }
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
  | { error: string };
