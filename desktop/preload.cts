import type { DesktopBridge } from "../web/src/lib/workbench-bridge.ts";
import type { DesktopRequest } from "./types.ts";
const { contextBridge, ipcRenderer }: typeof import("electron") = require("electron");
const invoke = (request: DesktopRequest) => ipcRenderer.invoke("tot:desktop", request);
const bridge: DesktopBridge = {
  reportConversationReady: () => invoke({ action: "conversation-ready" }),
  observeHostUpdate: (notice) => invoke({ action: "fleet-host-update", notice }),
  subscribeBrowserToolbarEdge: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, tabId: string, hovered: boolean) =>
      listener(tabId, hovered);
    ipcRenderer.on("tot:browser-toolbar-edge", handler);
    return () => ipcRenderer.removeListener("tot:browser-toolbar-edge", handler);
  },
  openBrowserMenu: (input) => invoke({ action: "browser-menu", input }),
  setFloatingPageCovered: (covered) => invoke({ action: "browser-float-covered", covered }),
  chooseProjectFolder: () => invoke({ action: "project-folder" }),
  browserLogin: (input) => invoke({ action: "browser-login", input }),
  pickPreview: (input) => invoke({ action: "pick", input }),
  cancelPreviewAnnotation: (input) => invoke({ action: "cancel-pick", input }),
  closeWindow: () => invoke({ action: "close-window" }),
  getBrowserClientId: () => invoke({ action: "browser-client-id" }),
  setMiniChatShortcut: (enabled) => invoke({ action: "mini-chat-shortcut", enabled }),
  subscribeWorkbenchShortcut: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, shortcut: unknown) => {
      if (
        shortcut === "main-chat" || shortcut === "work-area" || shortcut === "usage" || shortcut === "settings" ||
        shortcut === "close-tab" ||
        shortcut === "new-browser-tab" ||
        shortcut === "show-browser-toolbar" ||
        shortcut === "toggle-workbench-size" ||
        shortcut === "toggle-browser-toolbar" ||
        shortcut === "toggle-browser-annotation" ||
        shortcut === "attach-browser-screenshot" ||
        shortcut === "toggle-mini-chat" ||
        shortcut === "open"
      )
        listener(shortcut);
    };
    ipcRenderer.on("tot:workbench-shortcut", handler);
    return () => ipcRenderer.removeListener("tot:workbench-shortcut", handler);
  },
  subscribeBrowserAnnotation: (listener) => {
    let active = true;
    const receive = () => {
      void invoke({ action: "annotations" })
        .then((rows) => {
          if (active) for (const row of rows) listener(row);
        })
        .catch(() => {});
    };
    ipcRenderer.on("tot:browser-annotation", receive);
    receive();
    return () => {
      active = false;
      ipcRenderer.removeListener("tot:browser-annotation", receive);
    };
  },
  setComposerOverlay: (input) => invoke({ action: "composer-overlay", input }),
  composerOverlaySize: (input) => invoke({ action: "composer-overlay-size", input }),
  subscribeComposerOverlaySize: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, height: number) => listener(height);
    ipcRenderer.on("tot:composer-overlay-size", handler);
    return () => ipcRenderer.removeListener("tot:composer-overlay-size", handler);
  },

  subscribeBrowserFocus: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("tot:browser-focus-address", handler);
    return () => ipcRenderer.removeListener("tot:browser-focus-address", handler);
  },
  updates: (input, expectedVersion) => invoke({ action: "updates", input, expectedVersion }),
  subscribeUpdates: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      state: import("./updates.ts").UpdateState,
    ) => listener(state);
    ipcRenderer.on("tot:updates", handler);
    return () => ipcRenderer.removeListener("tot:updates", handler);
  },
  getState: () => invoke({ action: "state" }),
  createPreview: (input) => invoke({ action: "create", input }),
  command: (input) => invoke({ action: "command", input }),
  toggleVideoPictureInPicture: (input) => invoke({ action: "video-picture-in-picture", input }),
  setPreviewBounds: (input) => invoke({ action: "bounds", input }),
  setWorkbenchExpanded: (expanded) => invoke({ action: "workbench-expanded", expanded }),
  capturePreview: (input) => invoke({ action: "capture", input }),
  openExternal: (input) => invoke({ action: "external", input }),
  subscribe: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      state: Awaited<ReturnType<DesktopBridge["getState"]>>,
    ) => listener(state);
    ipcRenderer.on("tot:desktop-state", handler);
    return () => ipcRenderer.removeListener("tot:desktop-state", handler);
  },
};
contextBridge.exposeInMainWorld("totDesktop", bridge);
