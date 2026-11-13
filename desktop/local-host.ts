import {
  hostInstallerError,
  saveInstallerDiagnostic,
  installerProgress,
} from "./host-update-progress.ts";
import { app } from "electron";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readHostInstallation } from "./host-startup.ts";
import { DesktopHostSession } from "./host-session.ts";
import { ServiceSupervisor } from "./service-supervisor.ts";
import { access } from "node:fs/promises";
import type { HostInstallResult } from "../src/shared/host-update.ts";
const directory = dirname(fileURLToPath(import.meta.url));
let pending: Promise<HostInstallResult & { mode: "host" }> | undefined;
let hostSession: DesktopHostSession | undefined;
/** The app runs Tot's server and engine itself, as T3 Code runs its backend. */
const supervisor = new ServiceSupervisor(
  join(
    process.platform === "darwin"
      ? join(app.getPath("home"), "Library/Application Support/tot-host")
      : join(process.env.XDG_DATA_HOME ?? join(app.getPath("home"), ".local/share"), "tot-host"),
    "supervisor",
  ),
);
let listening: Promise<void> | undefined;
const supervising = () => (listening ??= supervisor.listen());
function ownedSession() {
  return (hostSession ??= new DesktopHostSession(join(directory, "host"), {
    ...process.env,
    TOT_SUPERVISOR: supervisor.directory,
    PATH: [
      join(app.getPath("home"), ".local/bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      process.env.PATH,
    ]
      .filter(Boolean)
      .join(":"),
  }));
}
export const stopLocalHost = async () => {
  try {
    await (hostSession?.stop() ?? Promise.resolve());
  } finally {
    // Stop the server before the engine; it would restart the engine while it runs.
    if (listening) await supervisor.close(["tot-local.service", "tot-chat.service"]);
  }
};
/** Seal native restart effects before the old app can quit. */
export const prepareLocalHostUpdate = () => ownedSession().prepareUpdate();
export const installedLocalHost = () => readHostInstallation(app.getPath("home"));
export async function startInstalledLocalHost() {
  if (!app.isPackaged) throw new Error("Start the configured development service separately.");
  await supervising();
  // A host still on its systemd or launchd unit moves under the app through one install.
  const spec = join(supervisor.directory, "tot-local.service.json");
  if (
    !(await access(spec).then(
      () => true,
      () => false,
    ))
  ) {
    await setupLocalHost();
    return;
  }
  await ownedSession().start();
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
  const report = installerProgress(progress);
  await supervising();
  const result = (await ownedSession()
    .install(report)
    .catch(async (error) => {
      try {
        await saveInstallerDiagnostic(app.getPath("userData"), error);
      } catch {
        console.error("Tot could not save its private installer diagnostic.");
      }
      throw hostInstallerError(error);
    })) as HostInstallResult;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(result.origin))
    throw new Error("The installed host returned an invalid local address.");
  return { ...result, mode: "host", origin: result.origin };
}
