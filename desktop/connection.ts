import type { errorMessage } from "../src/shared/json.ts";
import { app, BrowserWindow, ipcMain } from "electron";
import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { serviceOrigin } from "./guards.ts";

const directory = fileURLToPath(new URL(".", import.meta.url));
const settingsPath = () => join(app.getPath("userData"), "connection.json");
ipcMain.on("tot:connection-id", (event) => {
  event.returnValue = event.sender.id;
});
function connection(value: string) {
  const origin = serviceOrigin(value);
  if (process.platform === "darwin" && !origin.startsWith("https:"))
    throw new Error(
      "The Mac app is a remote client. Select your configured Tot host HTTPS address.",
    );
  return { mode: origin.startsWith("https:") ? "remote" : "local", origin };
}

export async function savedConnection() {
  if (process.env.TOT_DESKTOP_SERVICE) return connection(process.env.TOT_DESKTOP_SERVICE);
  try {
    return connection(JSON.parse(await readFile(settingsPath(), "utf8")).origin);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      console.error("Saved Tot connection could not be read. Choose the service again.");
  }
  return process.platform === "linux" ? connection("http://127.0.0.1:4317") : null;
}

export type ServiceConnection = { mode: string; origin: string };
let pending: Promise<ServiceConnection | null> | null;
export function chooseConnection(
  parent?: BrowserWindow | null,
  selected?: { origin: string } | null,
) {
  return (pending ??= new Promise<ServiceConnection | null>((resolve) => {
    const setup = new BrowserWindow({
      parent: parent ?? undefined,
      modal: Boolean(parent),
      width: 540,
      height: 420,
      resizable: false,
      title: "Connect Tot",
      backgroundColor: "#141517",
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(directory, "connection-preload.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });
    const page = pathToFileURL(join(directory, "connection.html")).href;
    let result: ServiceConnection | null = null;
    const channel = `tot:connection:${setup.webContents.id}`;
    ipcMain.handle(channel, async (event, value) => {
      if (
        !event.senderFrame ||
        event.sender !== setup.webContents ||
        event.senderFrame !== setup.webContents.mainFrame ||
        event.senderFrame.url !== page
      )
        throw new Error("Connection settings are only available in the local setup window.");
      if (value == null)
        return {
          origin: selected?.origin ?? "",
          remoteOnly: process.platform === "darwin",
          environmentOverride: Boolean(process.env.TOT_DESKTOP_SERVICE),
        };
      try {
        if (process.env.TOT_DESKTOP_SERVICE)
          throw new Error(
            "TOT_DESKTOP_SERVICE overrides this launch. Remove that environment override before changing the saved connection.",
          );
        const next = connection(value);
        const staged = `${settingsPath()}.next`;
        await writeFile(staged, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
        await rename(staged, settingsPath());
        result = next;
        setup.close();
        return { ok: true };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    });
    setup.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    setup.webContents.on("will-navigate", (event) => event.preventDefault());
    setup.webContents.on("will-redirect", (event) => event.preventDefault());
    setup.on("closed", () => {
      ipcMain.removeHandler(channel);
      resolve(result);
    });
    setup.webContents.on("did-fail-load", () => setup.close());
    void setup.loadFile(fileURLToPath(page)).catch(() => {
      if (!setup.isDestroyed()) setup.close();
    });
  }).finally(() => {
    pending = null;
  }));
}
