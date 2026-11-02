export type BrowserTabListing = { localTabId: string; url: string };

export type BrowserTabRequest =
  | { operation: "list" }
  | {
      operation: "close";
      localTabId: string;
      expectedUrl: string;
    };

export type BrowserTabCommand = BrowserTabRequest & { type: "manage-tabs"; requestId: string };

export type BrowserTabReply =
  | { tabs: BrowserTabListing[] }
  | { status: "closed" | "already-closed" }
  | { error: string };
