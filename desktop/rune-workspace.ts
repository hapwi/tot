import { app, dialog, session } from "electron";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { join } from "node:path";
import type { PairedDevice } from "../src/shared/pairing.ts";
import { savedConnection } from "./connection.ts";
import { serviceOrigin } from "./guards.ts";

async function deviceToken(endpoint: string) {
  const cookies = await session.defaultSession.cookies.get({ url: endpoint, name: "tot-device" });
  const [cookie] = cookies;
  if (
    cookies.length !== 1 ||
    !cookie?.secure ||
    !cookie.httpOnly ||
    !cookie.hostOnly ||
    cookie.domain !== new URL(endpoint).hostname ||
    cookie.path !== "/" ||
    !/^[\w-]{43}$/.test(cookie.value)
  )
    throw new Error("Pair this desktop with the host to open its channels.");
  return cookie.value;
}

async function runeConnection(endpoint: string, signal: AbortSignal) {
  if (endpoint.startsWith("http:")) return { endpoint };
  const selected = await savedConnection();
  if (selected?.origin !== endpoint) throw new Error("The selected Tot connection changed.");
  const accessToken = await deviceToken(endpoint);
  const response = await fetch(endpoint + "/api/machines", {
    // Existing installations can discover the paired instance through their authenticated cookie.
    headers: selected.pairedInstanceId
      ? {
          origin: endpoint,
          authorization: "Bearer " + accessToken,
          "x-tot-instance": selected.pairedInstanceId,
        }
      : { origin: endpoint, cookie: "tot-device=" + accessToken },
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (!response.ok) throw new Error("Reconnect this device to open its project channels.");
  const { instanceId, host, devices } = await response.json();
  const device: PairedDevice | undefined =
    Array.isArray(devices) && host?.currentDeviceId
      ? devices.find((row) => row?.deviceId === host.currentDeviceId)
      : undefined;
  if (
    !device ||
    typeof instanceId !== "string" ||
    !instanceId ||
    (selected.pairedInstanceId &&
      (selected.pairedInstanceId !== instanceId ||
        response.headers.get("x-tot-instance") !== instanceId)) ||
    device.instanceId !== instanceId ||
    device.endpoint !== endpoint ||
    device.origin !== endpoint ||
    device.revokedAt !== null ||
    (device.expiresAt !== null &&
      !(Number.isFinite(device.expiresAt) && device.expiresAt > Date.now())) ||
    !Array.isArray(device.scopes) ||
    !device.scopes.includes("read") ||
    accessToken !== (await deviceToken(endpoint))
  )
    throw new Error("The paired host or device changed. Reconnect to Tot.");
  return { endpoint, instanceId, accessToken, scopes: device.scopes, expiresAt: device.expiresAt };
}

/** One launcher per selected desktop connection. Credentials only cross a private stdin pipe. */
export type WorkspaceDestination = "main-chat" | "work-area" | "usage" | "settings";

export function runeWorkspace(address: string, setBusy: (busy: boolean) => void, navigate: (page: WorkspaceDestination) => void) {
  const endpoint = serviceOrigin(address);
  let active: AbortController | undefined;

  function finished(controller: AbortController) {
    if (active !== controller) return;
    active = undefined;
    setBusy(false);
  }

  async function launch(controller: AbortController) {
    const { signal } = controller;
    const record = await runeConnection(endpoint, signal);
    signal.throwIfAborted();
    const child = spawn(join(app.getAppPath(), "bin", "tot-rune"), [], {
      stdio: ["pipe", "pipe", "ignore"],
      signal,
    });
    const routes = createInterface({ input: child.stdout });
    routes.on("line", (line) => {
      if (!signal.aborted && (line === "main-chat" || line === "work-area" || line === "usage" || line === "settings")) navigate(line);
    });
    let launched = false;
    const changed = (
      _event: Electron.Event,
      cookie: Electron.Cookie,
      cause: string,
      removed: boolean,
    ) => {
      if (
        !record.accessToken ||
        cookie.name !== "tot-device" ||
        cookie.domain !== new URL(endpoint).hostname ||
        cookie.path !== "/"
      )
        return;
      // Renewing the same cookie emits an overwrite followed by an insertion.
      if (removed ? cause !== "overwrite" : cookie.value !== record.accessToken) controller.abort();
    };
    if (record.accessToken) session.defaultSession.cookies.on("changed", changed);
    child.once("close", (code) => {
      routes.close();
      session.defaultSession.cookies.off("changed", changed);
      finished(controller);
      if (launched && !signal.aborted && code !== 0)
        dialog.showErrorBox("Project Channels closed", "You can continue in the Tot workbench.");
    });
    await new Promise<void>((resolve, reject) => {
      child.on("error", reject);
      child.stdin.once("error", reject);
      child.stdin.end(JSON.stringify({ ...record, desktopNavigation: true }), (error?: Error | null) => {
        if (error) reject(error);
        else resolve();
      });
    });
    launched = !signal.aborted;
  }

  return {
    async open() {
      if (active) return;
      const controller = new AbortController();
      active = controller;
      setBusy(true);
      try {
        await launch(controller);
      } catch (error) {
        const cancelled = controller.signal.aborted;
        controller.abort();
        finished(controller);
        if (!cancelled)
          dialog.showErrorBox(
            "Channels could not open",
            error instanceof Error && !("code" in error)
              ? error.message
              : "The native workspace is unavailable. Continue in the Tot workbench.",
          );
      }
    },
    close() {
      active?.abort();
    },
  };
}
