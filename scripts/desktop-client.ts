import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { documentViewerAsset, documentViewerEntries, shellBuildSource } from "./client-build-source.ts";
import { assertNoInlineSourceMap } from "./packaged-source-maps.ts";

/** Stage only verified Office and PDF resources for the native host. */
export async function stageDocumentViewerBuild(root: string, directory: string) {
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
    documentViewerEntries.some((name) => typeof build.files[name] !== "string")
  )
    throw new Error(
      "Rebuild the Tot document viewers from the current clean sources with vp run build before packaging.",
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
      throw new Error("Invalid document viewer asset path.");
    if (/\.map$/i.test(name))
      throw new Error(`Packaged document viewer contains a source map: ${name}`);
    if (!documentViewerAsset(name))
      throw new Error(`Unexpected non-viewer asset in the embedded build: ${name}`);
    if (typeof expected !== "string") throw new Error("Invalid document viewer build digest.");
    const source = join(shell, name);
    if (!(await lstat(source)).isFile())
      throw new Error("Document viewer assets must be regular files.");
    const bytes = await readFile(source);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (expected !== digest) throw new Error(`The Tot document viewer asset changed: ${name}`);
    assertNoInlineSourceMap(name, bytes);
    const path = join(directory, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, bytes);
    files[name] = digest;
  }
  return { ...current, files, manifest };
}
