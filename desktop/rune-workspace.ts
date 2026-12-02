import { app, dialog, session } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { serviceOrigin } from "./guards.ts";

let running: ChildProcess | undefined;
let starting = false;

export async function openRuneWorkspace(address: string) {
  if (running || starting) return;
  starting = true;
  try {
    const endpoint = serviceOrigin(address);
    const record: { endpoint: string; instanceId?: string; accessToken?: string } = { endpoint };
    if (endpoint.startsWith("https:")) {
      const [device] = await session.defaultSession.cookies.get({
        url: endpoint,
        name: "tot-device",
      });
      if (!device) throw new Error("Pair this desktop with the host to open its channels.");
      const response = await session.defaultSession.fetch(
        endpoint + "/api/workbench/capabilities",
        {
          credentials: "include",
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!response.ok) throw new Error("The paired host is unavailable.");
      const meta = await response.json();
      if (typeof meta.instanceId !== "string" || !meta.instanceId)
        throw new Error("The host identity is unavailable.");
      record.instanceId = meta.instanceId;
      record.accessToken = device.value;
    }
    const binary = join(app.getAppPath(), "bin", "tot-rune");
    const child = spawn(binary, [], { stdio: ["pipe", "ignore", "ignore"] });
    running = child;
    child.once("error", () => {
      running = undefined;
      dialog.showErrorBox(
        "Channels could not open",
        "The native workspace executable is unavailable.",
      );
    });
    child.once("exit", (code) => {
      if (running === child) running = undefined;
      if (code) dialog.showErrorBox("Channels closed", "The native workspace exited unexpectedly.");
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(record));
  } catch (error) {
    dialog.showErrorBox(
      "Channels could not open",
      error instanceof Error ? error.message : "Reconnect to the Tot host.",
    );
  } finally {
    starting = false;
  }
}
app.on("before-quit", () => running?.kill());
