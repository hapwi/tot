import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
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
  const distribution = join(hostDirectory, "runtime/tot-chat");
  const manifestPath = join(hostDirectory, "out/tot-chat-artifact.json");
  const artifact = chatRuntimeArtifact(await readFile(manifestPath, "utf8"));
  if (
    artifact.distribution !== "runtime/tot-chat" ||
    digest(JSON.stringify(runtimeManifest(artifact))) !== artifact.distributionSha256
  )
    throw new Error("Cannot sign an invalid Tot Chat runtime manifest.");
  const pinned = new Map<string, string>();
  for (const file of binaries) {
    const name = relative(distribution, file).split(sep).join("/");
    if (name === ".." || name.startsWith("../")) continue;
    if (
      name === artifact.entryRelative ||
      !Object.hasOwn(artifact.files, name) ||
      digest(await readFile(file)) !== artifact.files[name]
    )
      throw new Error(`Cannot sign an unexpected Tot Chat runtime file: ${name}`);
    pinned.set(file, name);
  }

  for (const file of binaries) {
    sign(file);
    const name = pinned.get(file);
    if (name) artifact.files[name] = digest(await readFile(file));
  }
  if (pinned.size) {
    artifact.distributionSha256 = digest(JSON.stringify(runtimeManifest(artifact)));
    await writeFile(manifestPath, JSON.stringify(artifact, null, 2) + "\n");
  }
}
