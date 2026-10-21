import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { nativeWebArtifact } from "../src/shared/runtime-artifact.ts";
import { shellBuildSource } from "./client-build-source.ts";

/** Package UI only. Host state, provider runtimes and credentials never enter a desktop client. */
export async function stageDesktopClient(root: string, output: string) {
  const native = nativeWebArtifact(await readFile(join(root, "out/tot-web-artifact.json"), "utf8"));
  const pin = JSON.parse(await readFile(join(root, "vendor/tot-chat/SOURCE.json"), "utf8"));
  if (native.upstreamCommit !== pin.commit)
    throw new Error("Rebuild the native client from Tot's pinned T3 source before packaging.");
  const directory = join(output, "client");
  const files: Record<string, string> = {};
  const copy = async (source: string, name: string, expected?: string) => {
    if (
      !name ||
      name.startsWith("/") ||
      name.includes("\\") ||
      name.split("/").some((part) => !part || part === "." || part === "..")
    )
      throw new Error("Invalid desktop client asset path.");
    const path = join(source, name);
    if (!(await lstat(path)).isFile())
      throw new Error("Desktop client assets must be regular files.");
    const bytes = await readFile(path);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (expected !== undefined && expected !== digest)
      throw new Error(`The pinned native client asset changed: ${name}`);
    return { bytes, digest };
  };
  const put = async (name: string, bytes: Buffer, digest: string) => {
    const path = join(directory, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, bytes);
    files[name] = digest;
  };
  const shell = join(root, "dist");
  // Read only the built UI output, never the host's public fallback or private state.
  const shellBuild = JSON.parse(await readFile(join(shell, "tot-client-build.json"), "utf8"));
  const current = shellBuildSource(root);
  if (
    shellBuild.sourceCommit !== current.sourceCommit ||
    shellBuild.sourceDirty !== false ||
    current.sourceDirty ||
    shellBuild.hosted !== false ||
    !shellBuild.files ||
    typeof shellBuild.files !== "object" ||
    Array.isArray(shellBuild.files) ||
    typeof shellBuild.files["index.html"] !== "string"
  )
    throw new Error(
      "Rebuild the Tot interface from the current clean client sources with npm run build before packaging.",
    );
  for (const [name, expected] of Object.entries(shellBuild.files)) {
    if (typeof expected !== "string") throw new Error("Invalid Tot interface build digest.");
    const { bytes, digest } = await copy(shell, name, expected);
    await put(name, bytes, digest);
  }
  for (const [name, expected] of Object.entries(native.files)) {
    const { bytes, digest } = await copy(native.distribution, name, expected);
    await put(`code/${name}`, bytes, digest);
  }
  if (!files["code/index.html"]) throw new Error("The pinned native client is incomplete.");
  await writeFile(
    join(directory, "manifest.json"),
    JSON.stringify(
      {
        sourceCommit: shellBuild.sourceCommit,
        sourceDirty: shellBuild.sourceDirty,
        upstreamCommit: native.upstreamCommit,
        nativeRevision: native.revision,
        files,
      },
      null,
      2,
    ) + "\n",
  );
}
