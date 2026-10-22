import type { DesktopBridge } from "../web/src/lib/workbench-bridge.ts";
import type { DesktopRequest } from "./types.ts";
const { contextBridge, ipcRenderer }: typeof import("electron") = require("electron");
const invoke = (request: DesktopRequest) => ipcRenderer.invoke("tot:desktop", request);
const bridge: DesktopBridge = {
  subscribeBrowserFocus: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("tot:browser-focus-address", handler);
    return () => ipcRenderer.removeListener("tot:browser-focus-address", handler);
  },
  updates: (input) => invoke({ action: "updates", input }),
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
  setPreviewBounds: (input) => invoke({ action: "bounds", input }),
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
