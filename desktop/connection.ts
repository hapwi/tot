import { app, BrowserWindow, ipcMain, dialog, session } from "electron";
import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { serviceOrigin } from "./guards.ts";
import { setupLocalHost } from "./local-host.ts";
import { hostname } from "node:os";

const directory = fileURLToPath(new URL(".", import.meta.url));
const settingsPath = () => join(app.getPath("userData"), "connection.json");
ipcMain.on("tot:connection-id", (event) => {
  event.returnValue = event.sender.id;
});
function connection(value: string) {
  const origin = serviceOrigin(value);
  return { mode: origin.startsWith("https:") ? "remote" : "local", origin };
}

export async function savedConnection() {
  if (process.env.TOT_DESKTOP_SERVICE) return connection(process.env.TOT_DESKTOP_SERVICE);
  try {
    const saved = JSON.parse(await readFile(settingsPath(), "utf8"));
    const selected = connection(saved.origin);
    if (saved.mode === "host" && selected.mode === "local") return { ...selected, mode: "host" };
    return selected;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      console.error("Saved Tot connection could not be read. Choose the service again.");
  }
  return null;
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
      height: 620,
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
          remoteOnly: false,
          canHost: app.isPackaged,
          environmentOverride: Boolean(process.env.TOT_DESKTOP_SERVICE),
        };
      try {
        if (process.env.TOT_DESKTOP_SERVICE)
          throw new Error(
            "TOT_DESKTOP_SERVICE overrides this launch. Remove that environment override before changing the saved connection.",
          );
        let next: ServiceConnection;
        if (value === "host") next = await setupLocalHost();
        else if (value === "invitation") {
          const picked = await dialog.showOpenDialog(setup, {
            title: "Choose the invitation from your Tot host",
            properties: ["openFile"],
            filters: [{ name: "Tot connection", extensions: ["json"] }],
          });
          if (picked.canceled || !picked.filePaths[0]) return { ok: false };
          const text = await readFile(picked.filePaths[0], "utf8");
          if (Buffer.byteLength(text) > 8192)
            throw new Error(
              "Choose a Tot connection invitation, not a state or configuration file.",
            );
          const invitation = JSON.parse(text);
          const endpoint = serviceOrigin(invitation.endpoint);
          if (
            invitation.protocol !== "tot-pairing-v1" ||
            !endpoint.startsWith("https:") ||
            invitation.origin !== endpoint ||
            typeof invitation.instanceId !== "string" ||
            !/^[\w-]{43}$/.test(invitation.code) ||
            typeof invitation.expiresAt !== "number" ||
            !Number.isFinite(invitation.expiresAt) ||
            invitation.expiresAt <= Date.now()
          )
            throw new Error(
              "Create a new invitation for this host's HTTPS origin. Invitations expire after five minutes.",
            );
          const response = await fetch(`${endpoint}/pairing/exchange`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              Origin: endpoint,
              "X-Tot-Instance": invitation.instanceId,
            },
            body: JSON.stringify({ code: invitation.code, deviceLabel: hostname() }),
            redirect: "error",
            signal: AbortSignal.timeout(15000),
          });
          if (!response.ok)
            throw new Error(
              "The Tot host did not approve this invitation. Check its private network access and create a new invitation.",
            );
          const device = await response.json();
          if (
            device.instanceId !== invitation.instanceId ||
            device.endpoint !== endpoint ||
            !/^[\w-]{43}$/.test(device.accessToken)
          )
            throw new Error("The host identity does not match the invitation.");
          await session.defaultSession.cookies.set({
            url: endpoint,
            name: "tot-device",
            value: device.accessToken,
            httpOnly: true,
            secure: true,
            sameSite: "strict",
            expirationDate: device.expiresAt / 1000,
            path: "/",
          });
          next = connection(endpoint);
        } else next = connection(value);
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
