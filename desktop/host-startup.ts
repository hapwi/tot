import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { serviceOrigin } from "./guards.ts";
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
  if (
    typeof receipt.version !== "string" ||
    !/^\d+\.\d+\.\d+-alpha\.[1-9]\d*$/.test(receipt.version)
  )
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
  await run(
    join(bundle, "bin/node"),
    [
      "--input-type=module",
      "-e",
      "import { serviceStart } from './src/host-service.ts'; await serviceStart('tot-local.service');",
    ],
    { cwd: bundle, timeout: 20000, maxBuffer: 16384 },
  );
}

export function hostUpdateAvailable(installed: string, offered: string) {
  const parse = (value: string) =>
    /^(\d+)\.(\d+)\.(\d+)-alpha\.([1-9]\d*)$/.exec(value)?.slice(1).map(Number);
  const a = parse(offered),
    b = parse(installed);
  if (!a || !b || ![...a, ...b].every(Number.isSafeInteger)) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}
