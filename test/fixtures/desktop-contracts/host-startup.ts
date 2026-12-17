import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { serviceOrigin } from "../../../src/desktop-support/guards.ts";
import { newerVersion, releaseVersion } from "../../../src/desktop-support/release-version.ts";
const exec = promisify(execFile);

export async function readHostInstallation(
  home: string,
  platform = process.platform,
  dataHome = process.env.XDG_DATA_HOME,
) {
  const base =
    platform === "darwin"
      ? join(home, "Library/Application Support/tot-host")
      : join(dataHome ?? join(home, ".local/share"), "tot-host");
  let text;
  try {
    text = await readFile(join(base, "installation.json"), "utf8");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
  const receipt = JSON.parse(text);
  if (typeof receipt.version !== "string" || !releaseVersion(receipt.version))
    throw new Error(
      "The existing local host receipt has an invalid version. Its files were preserved.",
    );
  const origin = serviceOrigin(receipt.origin);
  if (!origin.startsWith("http://127.0.0.1:"))
    throw new Error("The local host receipt has an invalid address.");
  return {
    origin,
    version: receipt.version as string,
    instanceId: typeof receipt.instanceId === "string" ? receipt.instanceId : "",
  };
}

/** Start the installed service. Never invoke installation, migration or version selection on recovery. */
export async function startHostService(
  bundle: string,
  run: (
    file: string,
    args: readonly string[],
    options: { cwd: string; timeout: number; maxBuffer: number },
  ) => Promise<unknown> = exec,
) {
  const serviceModule = pathToFileURL(join(bundle, "src/host-service.ts")).href;
  await run(
    join(bundle, "bin/node"),
    [
      "--input-type=module",
      "-e",
      `const { serviceStart } = await import(${JSON.stringify(serviceModule)}); await serviceStart('tot-local.service');`,
    ],
    { cwd: bundle, timeout: 20000, maxBuffer: 16384 },
  );
}

export function hostUpdateAvailable(installed: string, offered: string) {
  return newerVersion(offered, installed);
}
