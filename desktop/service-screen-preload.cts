const { contextBridge, ipcRenderer }: typeof import("electron") = require("electron");
const channel = `tot:service-screen:${ipcRenderer.sendSync("tot:service-screen-id")}`;
contextBridge.exposeInMainWorld("totServiceScreen", {
  read: () => ipcRenderer.invoke(channel),
  action: (value: "retry" | "change" | "tailscale" | "open-app") =>
    ipcRenderer.invoke(channel, value),
  subscribe: (callback: (state: unknown) => void) => {
    const receive = (_event: unknown, state: unknown) => callback(state);
    ipcRenderer.on("tot:service-screen-state", receive);
    return () => ipcRenderer.removeListener("tot:service-screen-state", receive);
  },
});
