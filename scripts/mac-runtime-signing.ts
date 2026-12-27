import { createHash } from "node:crypto";
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function signMacHostBinaries(
  hostDirectory: string,
  binaries: readonly string[],
  sign: (path: string) => void,
) {
  const manifest = join(hostDirectory, "tot-host-release.json");
  const release = JSON.parse(await readFile(manifest, "utf8"));
  const root = await realpath(hostDirectory);
  const host = join(root, "bin/tot-host");
  const allowed = new Set([host, join(root, "resources/bin/tot-tailnet")]);
  for (const file of binaries) {
    const path = await realpath(file);
    if (!(await lstat(file)).isFile() || !allowed.delete(path))
      throw new Error("Unexpected native host binary.");
  }
  const digest = async () => createHash("sha256").update(await readFile(host)).digest("hex");
  if (allowed.has(host) ||
      release.binarySha256 !== await digest())
    throw new Error("Cannot sign a missing or mismatched Blood host.");

  for (const file of binaries) sign(file);
  // Rune verifies the installed bytes. Codesigning changes the executable
  // after staging, before the outer app seals this manifest.
  release.binarySha256 = await digest();
  await writeFile(manifest, JSON.stringify(release, null, 2) + "\n");
}
