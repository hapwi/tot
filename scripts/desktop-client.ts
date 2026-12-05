import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { shellBuildSource } from "./client-build-source.ts";
import { assertNoInlineSourceMap } from "./packaged-source-maps.ts";

/** Stage the current build without copying old hashed assets retained for running clients. */
export async function stageShellBuild(root: string, directory: string) {
  const shell = join(root, "dist");
  const manifest = await readFile(join(shell, "tot-client-build.json"), "utf8");
  const build = JSON.parse(manifest);
  const current = shellBuildSource(root);
  if (
    build.sourceCommit !== current.sourceCommit ||
    build.sourceDirty !== false ||
    current.sourceDirty ||
    build.hosted !== false ||
    !build.files ||
    typeof build.files !== "object" ||
    Array.isArray(build.files) ||
    typeof build.files["index.html"] !== "string"
  )
    throw new Error(
      "Rebuild the Tot interface from the current clean client sources with npm run build before packaging.",
    );
  const files: Record<string, string> = {};
  for (const [name, expected] of Object.entries(build.files)) {
    if (
      !name ||
      name.startsWith("/") ||
      name.includes("\\") ||
      ["manifest.json", "tot-client-build.json"].includes(name) ||
      name.split("/").some((part) => !part || part === "." || part === "..")
    )
      throw new Error("Invalid desktop client asset path.");
    if (/\.map$/i.test(name))
      throw new Error(`Packaged interface build contains a source map: ${name}`);
    if (typeof expected !== "string") throw new Error("Invalid Tot interface build digest.");
    const source = join(shell, name);
    if (!(await lstat(source)).isFile())
      throw new Error("Desktop client assets must be regular files.");
    const bytes = await readFile(source);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (expected !== digest) throw new Error(`The Tot interface asset changed: ${name}`);
    assertNoInlineSourceMap(name, bytes);
    const path = join(directory, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, bytes);
    files[name] = digest;
  }
  return { ...current, files, manifest };
}

/** Package UI only. Host state, provider runtimes and credentials never enter a desktop client. */
export async function stageDesktopClient(root: string, output: string) {
  const directory = join(output, "client");
  const { sourceCommit, sourceDirty, files } = await stageShellBuild(root, directory);
  await writeFile(
    join(directory, "manifest.json"),
    JSON.stringify(
      {
        sourceCommit,
        sourceDirty,
        interface: "tot-react-v1",
        files,
      },
      null,
      2,
    ) + "\n",
  );
}
