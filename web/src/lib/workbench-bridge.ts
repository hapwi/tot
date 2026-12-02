import type {
  PreviewAnnotationPayload,
  DesktopPreviewAnnotationTheme,
} from "../../../desktop/browser-annotation-types.ts";
import type { BrowserViewport } from "../../../desktop/browser-viewport.ts";
/** Tot's isolated desktop shell contract. Browser guests never receive this bridge. */

/** Controls a version-2 desktop shell advertises in `capabilities`. A version-1 shell has none of them. */
export type BridgeCapability =
  | "deviceToolbar"
  | "annotate"
  | "videoPictureInPicture"
  | "floatingVideo"
  | "floatingPage"
  | "composerOverlay"
  | "stop"
  | "hardReload"
  | "zoom"
  | "devtools"
  | "colorScheme"
  | "clearData"
  | "capture"
  | "openExternal"
  | "setProject"
  | "totControl"
  | "browserPasswords"
  | "browserMenu"
  | "idempotentCreate";
export type ColorScheme = "system" | "light" | "dark";
export type PreviewOrigin = "user" | "tot" | "popup";
export type BrowserMenuAction =
  | "passwords"
  | "pip"
  | "feed"
  | "page"
  | "device"
  | "adBlocking"
  | "hardReload"
  | "devtools"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset"
  | "system"
  | "light"
  | "dark"
  | "cookies"
  | "cache";

export type PreviewTab = {
  id: string;
  projectId: string | null;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error: string | null;
  /** Version 2 only. */
  favicon?: string | null;
  zoomFactor?: number;
  colorScheme?: ColorScheme;
  origin?: PreviewOrigin;
  retainedOnReload?: boolean;
  revealRequestId?: string;
  requestId?: string | null;
  creationKey?: string | null;
  viewport?: BrowserViewport | null;
  videoPictureInPicture?: boolean;
  floatingVideo?: boolean;
  floatingPage?: boolean;
  privateLogin?: boolean;
  passwordField?: boolean;
  adBlocking?: boolean;
  /**
   * Who controls this tab while Tot automation is attached (`totControl` shells only).
   * "tot": Tot is acting, so page input is paused until the user takes over.
   * "you": the user took over; Tot cannot act here until the user hands it back.
   */
  controlledBy?: "tot" | "you" | null;
  agentThreadId?: string;
};

export type DesktopSnapshot = {
  /** Absent on a version-1 shell, which supports only activate, back, forward, reload, close, navigate, capture and open externally. */
  version?: 1 | 2;
  revision?: number;
  /** Changes when closing the desktop window clears its work area. */
  workAreaSessionId?: string;
  platform: string;
  nativePreview: true;
  automation?: "manual" | "device";
  browserClientId?: string;
  browserError?: string;
  capabilities?: BridgeCapability[];
  maxTabs?: number;
  tabs: PreviewTab[];
  activeTabId: string | null;
  /** Only a shell running on the service host may advertise service-host locality. */
  previewHost?: {
    instanceId: string;
    environmentId: string;
    locality: "service-host" | "remote";
  } | null;
  /** Set while the Tot coordinator is operating the browser, if the shell reports it. */
  controlledBy?: "tot" | null;
};

export type PreviewCommand =
  | {
      type:
        | "activate"
        | "back"
        | "forward"
        | "reload"
        | "close"
        | "stop"
        | "hardReload"
        | "devtools"
        | "passwords"
        | "adBlocking"
        | "takeOver"
        | "handBack";
      tabId: string;
    }
  | { type: "navigate"; tabId: string; url: string }
  | { type: "viewport"; tabId: string; value: BrowserViewport | null }
  | { type: "zoom"; tabId: string; value: "in" | "out" | "reset" }
  | { type: "colorScheme"; tabId: string; value: ColorScheme }
  | { type: "clearData"; tabId: string; data: "cookies" | "cache" }
  | { type: "setProject"; tabId: string; projectId: string | null };
export function isMiniChatShortcut(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
) {
  const modifier = /Mac|iPhone|iPad|iPod/i.test(navigator.platform)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
  return modifier && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "m";
}

export type PreviewBounds = {
  tabId: string;
  cornerRadius?: number;
  visible: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  toolbar?: { inset: number; edge?: PreviewBounds["bounds"]; hideWindowControls?: boolean };
};
export type DesktopBridge = {
  reportConversationReady?: () => Promise<boolean | void>;
  observeHostUpdate?: (
    notice: import("../../../src/shared/host-update.ts").HostUpdateNotice | null,
  ) => Promise<void>;
  subscribeBrowserToolbarEdge?(listener: (tabId: string, hovered: boolean) => void): () => void;
  openBrowserMenu?(input: {
    tabId: string;
    x: number;
    y: number;
  }): Promise<BrowserMenuAction | null>;
  setFloatingPageCovered?(covered: boolean): Promise<void>;
  chooseProjectFolder?(): Promise<string | null>;
  browserLogin?: {
    (input: {
      type: "status";
    }): Promise<import("../../../desktop/browser-login-types.ts").BrowserLoginStatus>;
    (input: {
      type: "sources";
    }): Promise<import("../../../desktop/browser-login-types.ts").BrowserImportSource[]>;
    (
      input:
        | { type: "import"; sourceId: string; profileId: string; operationId: string }
        | { type: "import-site"; sourceId: string; profileId: string; operationId: string; site: string }
        | { type: "cancel"; operationId: string },
    ): Promise<import("../../../desktop/browser-login-types.ts").CookieImportState>;
    (input: { type: "safari-permission" }): Promise<void>;
  };
  pickPreview?(input: {
    tabId: string;
    theme?: DesktopPreviewAnnotationTheme;
  }): Promise<PreviewAnnotationPayload | null>;
  cancelPreviewAnnotation?(input: { tabId: string }): Promise<void>;
  toggleVideoPictureInPicture?(input: {
    tabId: string;
    feed?: boolean;
    page?: boolean;
  }): Promise<
    import("../../../desktop/video-picture-in-picture.ts").VideoPictureInPictureResult | void
  >;
  closeWindow?(): Promise<void>;
  getBrowserClientId?(): Promise<string | undefined>;
  setMiniChatShortcut?(enabled: boolean): Promise<void>;
  subscribeWorkbenchShortcut?(
    listener: (shortcut:
      | import("../../../desktop/rune-workspace.ts").WorkspaceDestination
      | "close-tab"
      | "new-browser-tab"
      | "show-browser-toolbar"
      | import("../../../desktop/workbench-shortcuts.ts").WorkbenchActionShortcut
      | "toggle-mini-chat"
      | "open") => void,
  ): () => void;
  subscribeBrowserAnnotation?(listener: (annotation: PreviewAnnotationPayload) => void): () => void;
  setComposerOverlay?(input: {
    visible: boolean;
    focus?: boolean;
    bounds: { x: number; y: number; width: number; height: number };
  }): Promise<void>;
  composerOverlaySize?(input: { height: number }): Promise<void>;
  subscribeComposerOverlaySize?(listener: (height: number) => void): () => void;

  subscribeBrowserFocus?(listener: () => void): () => void;
  updates?(
    action: "state" | "check" | "download" | "install" | "release" | "host",
    expectedVersion?: string,
  ): Promise<import("../../../desktop/updates.ts").UpdateState>;
  subscribeUpdates?(
    listener: (state: import("../../../desktop/updates.ts").UpdateState) => void,
  ): () => void;
  getState(): Promise<DesktopSnapshot>;
  createPreview(input: {
    url?: string;
    projectId?: string | null;
    activate?: boolean;
    origin?: PreviewOrigin;
    requestId?: string;
    creationKey?: string;
    expectedHost?: string;
  }): Promise<DesktopSnapshot>;
  command(input: PreviewCommand): Promise<DesktopSnapshot>;
  setPreviewBounds(input: PreviewBounds): Promise<void>;
  setWorkbenchExpanded?(expanded: boolean): Promise<void>;
  subscribe(listener: (state: DesktopSnapshot) => void): () => void;
  capturePreview(input: {
    tabId: string;
    display?: boolean;
  }): Promise<{ dataUrl: string; url: string; title: string }>;
  openExternal(input: { url: string }): Promise<void>;
};
declare global {
  interface Window {
    totDesktop?: DesktopBridge;
  }
}
export const desktopBridge = () => window.totDesktop ?? null;

/** Whether the shell advertises a control. A version-1 shell advertises none, so only its original controls work. */
export const hasCapability = (snapshot: DesktopSnapshot | null, capability: BridgeCapability) =>
  snapshot?.version === 2 && Boolean(snapshot.capabilities?.includes(capability));

/** Capture and open-externally shipped with version 1, so they stay available there. */
export const canCapture = (snapshot: DesktopSnapshot | null) =>
  snapshot !== null && (snapshot.version !== 2 || hasCapability(snapshot, "capture"));
export const canOpenExternal = (snapshot: DesktopSnapshot | null) =>
  snapshot !== null && (snapshot.version !== 2 || hasCapability(snapshot, "openExternal"));
export type Workspace = {
  scope: "project-root" | "thread-worktree";
  projectId: string;
  threadId?: string;
  root: string;
  observedAt: string;
};
export type ProjectEntry = { name: string; path: string; kind: "directory" | "file" };
export type ProjectFiles = {
  projectId: string;
  path: string;
  entries: ProjectEntry[];
  truncated: boolean;
  workspace?: Workspace;
};
export type ProjectFile = {
  projectId: string;
  path: string;
  kind: "text" | "image" | "unsupported";
  text?: string;
  mimeType?: string;
  url?: string;
  sizeBytes: number;
  truncated: boolean;
  revision?: string;
  lineCount?: number;
  workspace?: Workspace;
};
export type ChangeFile = {
  path: string;
  status: string;
  previousPath?: string;
  additions?: number | null;
  deletions?: number | null;
};
export type ProjectChanges = {
  projectId: string;
  branch: string;
  files: ChangeFile[];
  diff?: string;
  binary?: boolean;
  target?: string;
  scope?: "branch" | "working-tree";
  baseRef?: string | null;
  headRef?: string;
  generatedAt?: string;
  truncated: boolean;
  workspace?: Workspace;
};
export type WorkspaceTarget = {
  id: string;
  kind: "checkout" | "thread";
  threadId?: string;
  title: string;
  branch: string;
  baseRef: string | null;
  dirty: number | null;
};
export type WorkbenchCapabilities = {
  files: "local-read-only";
  changes: "local-read-only";
  pullRequests?: boolean;
  terminal: "unavailable";
  preview: "desktop-only";
  previewAutomation: "not-exposed-by-external-t3";
  limits: string;
};
