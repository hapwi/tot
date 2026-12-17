import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const documentViewerEntries = ["office.html", "pdf-preview.html"] as const;

export function documentViewerAsset(name: string) {
  return (
    documentViewerEntries.some((entry) => entry === name) ||
    name === "LICENSE" ||
    name === "LICENSE.t3" ||
    (/^(assets|static|licenses)\//.test(name) &&
      !name.startsWith("assets/pwa/") &&
      !/\.webmanifest$/i.test(name))
  );
}

/** Only inputs to the embedded viewer build; held documentation is not an input. */
const shellInputs = [
  "native-viewers",
  "public/assets",
  "src",
  ":(exclude)src/theme-init.js",
  ":(exclude)public/assets/pwa",
  "scripts/client-build-source.ts",
  "vite.config.ts",
  "LICENSE",
  "package.json",
  "bun.lock",
];
export function shellBuildSource(root: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  return {
    sourceCommit: git("rev-parse", "HEAD"),
    sourceDirty: Boolean(
      git("status", "--porcelain", "--untracked-files=all", "--", ...shellInputs),
    ),
  };
}

export function writeShellBuildManifest(
  root: string,
  output: string,
  source: ReturnType<typeof shellBuildSource>,
  names: Iterable<string>,
  hosted: boolean,
) {
  const current = shellBuildSource(root);
  if (current.sourceCommit !== source.sourceCommit || current.sourceDirty !== source.sourceDirty)
    throw new Error("Tot interface sources changed while building. Rebuild before packaging.");
  const files = Object.fromEntries(
    [...new Set(names)].sort().map((name) => [
      name,
      createHash("sha256")
        .update(readFileSync(join(output, name)))
        .digest("hex"),
    ]),
  );
  writeFileSync(
    join(output, "tot-client-build.json"),
    JSON.stringify({ ...source, hosted, files }, null, 2) + "\n",
  );
}
