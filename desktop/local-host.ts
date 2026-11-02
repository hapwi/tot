import {
  hostInstallerError,
  saveInstallerDiagnostic,
  installerProgress,
} from "./host-update-progress.ts";
import { app } from "electron";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readHostInstallation, startHostService } from "./host-startup.ts";
import type { HostInstallResult } from "../src/shared/host-update.ts";
const exec = promisify(execFile);
const directory = dirname(fileURLToPath(import.meta.url));
let pending: Promise<HostInstallResult & { mode: "host" }> | undefined;
export const installedLocalHost = () => readHostInstallation(app.getPath("home"));
export async function startInstalledLocalHost() {
  if (!app.isPackaged) throw new Error("Start the configured development service separately.");
  await startHostService(join(directory, "host"));
}
export async function openLocalHost() {
  const installed = await installedLocalHost();
  if (!installed) return setupLocalHost();
  await startInstalledLocalHost();
  return { ...installed, mode: "host" as const };
}
/** Only explicit setup or Update actions run the installer; authorized idle retries share it. */
export function setupLocalHost(progress: (reason: string) => void = () => {}) {
  return (pending ??= installLocalHost(progress).finally(() => {
    pending = undefined;
  }));
}
async function installLocalHost(
  progress: (reason: string) => void,
): Promise<HostInstallResult & { mode: "host" }> {
  if (!app.isPackaged)
    throw new Error(
      "Host setup is available in installed releases. Development uses its separately configured service.",
    );
  const root = join(directory, "host");
  const report = installerProgress(progress);
  const installing = exec(join(root, "bin/node"), [join(root, "scripts/host-install.ts")], {
    timeout: 600000,
    maxBuffer: 65536,
    env: {
      ...process.env,
      PATH: [
        join(app.getPath("home"), ".local/bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        process.env.PATH,
      ]
        .filter(Boolean)
        .join(":"),
    },
  });
  installing.child.stderr?.on("data", (chunk: Buffer) => report(chunk.toString()));
  const { stdout } = await installing.catch(async (error) => {
    try {
      await saveInstallerDiagnostic(app.getPath("userData"), error);
    } catch {
      console.error("Tot could not save its private installer diagnostic.");
    }
    throw hostInstallerError(error);
  });
  const result = JSON.parse(stdout.trim().split("\n").at(-1)!);
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(result.origin))
    throw new Error("The installed host returned an invalid local address.");
  return { ...result, mode: "host", origin: result.origin };
}
