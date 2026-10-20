import type { ConnectionBridge } from "./types.ts";
const { contextBridge, ipcRenderer }: typeof import("electron") = require("electron");
const channel = `tot:connection:${ipcRenderer.sendSync("tot:connection-id")}`;
const bridge: ConnectionBridge = {
  read: () => ipcRenderer.invoke(channel),
  save: (origin: string) => ipcRenderer.invoke(channel, origin),
};
contextBridge.exposeInMainWorld("totConnection", bridge);
