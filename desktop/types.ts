import type { BrowserWindow, Rectangle, View, WebContentsView } from "electron";
import type {
  DesktopBridge,
  DesktopSnapshot,
  PreviewBounds,
  PreviewCommand,
  PreviewTab,
} from "../web/src/lib/workbench-bridge.ts";

export type CreatePreview = Parameters<DesktopBridge["createPreview"]>[0];
export type DesktopCommand =
  | PreviewCommand
  | { type: "zoom"; tabId: string; factor: number; value?: "in" | "out" | "reset" };
export type DesktopRequest =
  | { action: "conversation-ready" }
  | {
      action: "fleet-host-update";
      notice: import("../src/shared/host-update.ts").HostUpdateNotice | null;
    }
  | { action: "browser-menu"; input: { tabId: string; x: number; y: number } }
  | { action: "browser-float-covered"; covered: boolean }
  | { action: "project-folder" }
  | { action: "browser-login"; input: import("./browser-login-types.ts").BrowserLoginRequest }
  | {
      action: "pick";
      input: {
        tabId: string;
        theme?: import("./browser-annotation-types.ts").DesktopPreviewAnnotationTheme;
      };
    }
  | { action: "cancel-pick"; input: { tabId: string } }
  | { action: "video-picture-in-picture"; input: { tabId: string; feed?: boolean; page?: boolean } }
  | { action: "annotations" }
  | { action: "close-window" }
  | { action: "browser-client-id" }
  | { action: "mini-chat-shortcut"; enabled: boolean }
  | {
      action: "composer-overlay";
      input: {
        visible: boolean;
        focus?: boolean;
        bounds: { x: number; y: number; width: number; height: number };
      };
    }
  | { action: "composer-overlay-size"; input: { height: number } }
  | {
      action: "updates";
      input: "state" | "check" | "download" | "install" | "release" | "host";
      expectedVersion?: string;
    }
  | { action: "state" }
  | { action: "create"; input?: CreatePreview }
  | { action: "command"; input: DesktopCommand }
  | { action: "bounds"; input: PreviewBounds }
  | { action: "workbench-expanded"; expanded: boolean }
  | { action: "capture"; input: { tabId: string; display?: boolean } }
  | { action: "external"; input: { url: string } };
export type NativePreview = {
  cornerRadius?: number;
  viewportReady?: boolean;
  view: WebContentsView;
  clip: View;
  pageBounds: Rectangle;
  toolbarInset: number;
  toolbarBounds?: Rectangle;
  watchToolbarEdge: boolean;
  toolbarCovered?: boolean;
  hideBrowserWindowControls?: boolean;
  toolbarEdgeHovered?: boolean;
  browserKey?: import("../src/shared/browser-transport.ts").DesktopBrowserKey;
  backgroundAgent?: boolean;
  attached: boolean;
  toggleVideoPictureInPicture?: ReturnType<
    typeof import("./video-picture-in-picture.ts").videoPictureInPicture
  >;
  floatingWindow?: ReturnType<typeof import("./floating-video.ts").createFloatingBrowser>;
  environmentId: string | null;
  documentOrigin: string | null;
  state: PreviewTab;
};
export type DesktopVerification = {
  window: BrowserWindow;
  tabs: Map<string, NativePreview>;
  bounds: (input: PreviewBounds) => void;
  snapshot: () => DesktopSnapshot;
  directory: string;
};
export type ConnectionSettings = {
  origin: string;
  remoteOnly: boolean;
  environmentOverride: boolean;
  canHost: boolean;
};
export type ConnectionBridge = {
  read: () => Promise<ConnectionSettings>;
  save: (origin: string) => Promise<{ ok?: boolean; error?: string }>;
};
export type ServiceScreenState = {
  origin: string;
  checking: boolean;
  error: string;
  canOpenTailscale: boolean;
  updating?: boolean;
  detail?: string;
  progress?: number;
  updateRecovery?: "host" | "conversation";
  canOpenApp?: boolean;
};
declare global {
  interface Window {
    totConnection: ConnectionBridge;
    totServiceScreen: {
      read: () => Promise<ServiceScreenState>;
      action: (action: "retry" | "change" | "tailscale" | "open-app") => Promise<void>;
      subscribe: (callback: (state: ServiceScreenState) => void) => () => void;
    };
  }
}
