import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { shellBuildSource } from "./client-build-source.ts";

/** Package UI only. Host state, provider runtimes and credentials never enter a desktop client. */
export async function stageDesktopClient(root: string, output: string) {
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
      throw new Error(`The Tot interface asset changed: ${name}`);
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
  await writeFile(
    join(directory, "manifest.json"),
    JSON.stringify(
      {
        sourceCommit: shellBuild.sourceCommit,
        sourceDirty: shellBuild.sourceDirty,
        interface: "tot-react-v1",
        files,
      },
      null,
      2,
    ) + "\n",
  );
}
