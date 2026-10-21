import { app } from "electron";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);
const directory = dirname(fileURLToPath(import.meta.url));
export async function setupLocalHost() {
  if (!app.isPackaged)
    throw new Error(
      "Host setup is available in installed releases. Development uses its separately configured service.",
    );
  const root = join(directory, "host");
  const { stdout } = await exec(join(root, "bin/node"), [join(root, "scripts/host-install.ts")], {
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
  const result = JSON.parse(stdout.trim().split("\n").at(-1)!);
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(result.origin))
    throw new Error("The installed host returned an invalid local address.");
  return { mode: "host", origin: result.origin as string };
}
