import { WebContentsView, ipcMain, type BrowserWindow } from "electron";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import type { ServiceScreenState } from "./types.ts";

const directory = fileURLToPath(new URL(".", import.meta.url));
ipcMain.on("tot:service-screen-id", (event) => {
  event.returnValue = event.sender.id;
});

export function createServiceScreen(
  window: BrowserWindow,
  options: {
    origin: string;
    retry: () => void;
    openApp: () => void;
    change: () => Promise<void>;
    openTailscale?: () => Promise<void>;
    hidden: () => void;
    ready: () => void;
  },
) {
  const view = new WebContentsView({
    webPreferences: {
      preload: join(directory, "service-screen-preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  view.setBackgroundColor("#1c1c1c");
  view.setVisible(false);
  const page = pathToFileURL(join(directory, "service-screen.html")).href;
  const channel = `tot:service-screen:${view.webContents.id}`;
  let shown = false;
  let loaded = false;
  let state: ServiceScreenState = {
    origin: options.origin,
    checking: true,
    error: "",
    canOpenTailscale: Boolean(options.openTailscale),
  };
  const publish = () => {
    if (!view.webContents.isDestroyed()) view.webContents.send("tot:service-screen-state", state);
  };
  const front = () => {
    if (!shown || window.isDestroyed()) return;
    const [width, height] = window.getContentSize();
    const bounds = view.getBounds();
    if (bounds.width !== width || bounds.height !== height)
      view.setBounds({ x: 0, y: 0, width, height });
    if (window.contentView.children.at(-1) !== view) window.contentView.addChildView(view);
  };
  ipcMain.handle(channel, async (event, action) => {
    if (
      event.sender !== view.webContents ||
      event.senderFrame !== view.webContents.mainFrame ||
      event.senderFrame?.url !== page
    )
      throw new Error("Connection recovery is only available in its local screen.");
    if (action === undefined) return state;
    if (!shown || state.updating) return;
    if (action === "retry") options.retry();
    else if (action === "open-app" && state.canOpenApp) options.openApp();
    else if (action === "change") await options.change();
    else if (action === "tailscale" && options.openTailscale) {
      try {
        await options.openTailscale();
      } catch {
        state = {
          ...state,
          error: "Open Tailscale from Applications, then turn on its connection.",
        };
        publish();
      }
    } else throw new Error("Unknown connection recovery action.");
  });
  view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  view.webContents.on("will-navigate", (event) => event.preventDefault());
  view.webContents.on("will-redirect", (event) => event.preventDefault());
  view.webContents.on("will-attach-webview", (event) => event.preventDefault());
  view.webContents.once("did-finish-load", () => {
    loaded = true;
    if (shown) options.ready();
  });
  void view.webContents.loadURL(page).catch(console.error);
  window.on("resize", front);
  return {
    get visible() {
      return shown;
    },
    front,
    show(
      next: Omit<ServiceScreenState, "origin" | "canOpenTailscale" | "error"> & {
        error?: string;
      },
    ) {
      if (window.isDestroyed()) return;
      state = {
        ...next,
        origin: options.origin,
        canOpenTailscale: Boolean(options.openTailscale),
        error:
          next.error ??
          (!shown || next.updating || next.updateRecovery || state.updating || state.updateRecovery
            ? ""
            : state.error),
      };
      const entering = !shown;
      shown = true;
      front();
      if (entering) view.setVisible(true);
      publish();
      if (loaded) options.ready();
    },
    hide() {
      if (!shown) return;
      shown = false;
      view.setVisible(false);
      window.contentView.removeChildView(view);
      if (window.isFocused()) window.webContents.focus();
      options.hidden();
    },
    close() {
      shown = false;
      window.removeListener("resize", front);
      ipcMain.removeHandler(channel);
      if (!view.webContents.isDestroyed()) view.webContents.close();
    },
  };
}
