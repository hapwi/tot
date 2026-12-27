import { access, chmod, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";

// Older desktops invoke bin/node scripts/host-install.js from the staged
// host directory. The launcher only enters Rune. The marker is never run.
const launcher = join(import.meta.dirname, "host-update-bridge.sh");

export async function addHostUpdateBridge(root: string) {
  await mkdir(join(root, "scripts"), { recursive: true });
  await writeFile(join(root, "scripts/host-install.js"), "", { flag: "wx" });
  await writeFile(join(root, "bin/node"), await readFile(launcher), { flag: "wx" });
  await chmod(join(root, "bin/node"), 0o755);
  // The Node supervisor cannot be inherited by a Blood desktop.
  const path = join(root, "tot-host-release.json");
  const release = JSON.parse(await readFile(path, "utf8"));
  release.runeHostRelaunch = 2;
  await writeFile(path, JSON.stringify(release) + "\n");
}

export async function verifyHostUpdateBridge(root: string, required = false) {
  const inspect = (file: string) => lstat(join(root, file)).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const node = await inspect("bin/node");
  const marker = await inspect("scripts/host-install.js");
  if (await inspect("runtime") || await inspect("scripts/host-install.ts") ||
      ((required || node || marker) && (!node?.isFile() || !marker?.isFile() || marker.size ||
       !(await inspect("scripts"))?.isDirectory() ||
       !(await readFile(join(root, "bin/node"))).equals(await readFile(launcher)))))
    throw new Error("Unexpected host runtime in this desktop artifact.");
  if (node) await access(join(root, "bin/node"), constants.X_OK);
}
