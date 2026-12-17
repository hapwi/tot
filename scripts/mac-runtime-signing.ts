import { createHash } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { chatRuntimeArtifact, runtimeManifest } from "../src/shared/runtime-artifact.ts";

function digest(bytes: Buffer | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function signMacHostBinaries(
  hostDirectory: string,
  binaries: readonly string[],
  sign: (path: string) => void,
) {
  const distribution = await realpath(join(hostDirectory, "runtime/tot-chat"));
  const manifestPath = join(hostDirectory, "out/tot-chat-artifact.json");
  const artifact = chatRuntimeArtifact(await readFile(manifestPath, "utf8"));
  if (
    artifact.distribution !== "runtime/tot-chat" ||
    digest(JSON.stringify(runtimeManifest(artifact))) !== artifact.distributionSha256
  )
    throw new Error("Cannot sign an invalid Tot Chat runtime manifest.");
  const relativeRuntime = (file: string) => relative(distribution, file).split(sep).join("/");
  const insideRuntime = (name: string) => name !== "" && name !== ".." && !name.startsWith("../");
  const pinned = new Map<string, string[]>();
  for (const file of binaries) {
    const canonical = await realpath(file);
    const name = relativeRuntime(canonical);
    if (insideRuntime(name)) pinned.set(canonical, []);
  }
  if (pinned.size) {
    // Node's recursive manifest walk includes file paths through directory symlinks.
    // Codesign acts on the physical file, so all recorded paths to it must agree.
    for (const name of Object.keys(artifact.files)) {
      if (name.split("/").some((part) => part === "" || part === "." || part === ".."))
        throw new Error("Cannot sign an invalid Tot Chat runtime path.");
      const canonical = await realpath(join(distribution, name));
      if (!insideRuntime(relativeRuntime(canonical)))
        throw new Error(`Tot Chat runtime path escaped its distribution: ${name}`);
      pinned.get(canonical)?.push(name);
    }
    for (const [canonical, names] of pinned) {
      const before = digest(await readFile(canonical));
      if (!names.length || names.some((name) =>
        name === artifact.entryRelative || artifact.files[name] !== before))
        throw new Error(`Cannot sign an unexpected Tot Chat runtime file: ${relativeRuntime(canonical)}`);
    }
  }

  for (const file of binaries) {
    const canonical = await realpath(file);
    sign(file);
    const aliases = pinned.get(canonical);
    if (aliases?.length) {
      const after = digest(await readFile(canonical));
      for (const name of aliases) artifact.files[name] = after;
    }
  }
  if (pinned.size) {
    artifact.distributionSha256 = digest(JSON.stringify(runtimeManifest(artifact)));
    await writeFile(manifestPath, JSON.stringify(artifact, null, 2) + "\n");
  }
}
