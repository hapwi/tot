import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Only inputs to the desktop interface build; held documentation and generated fallback JS are not inputs. */
const shellInputs = [
  "web",
  "LICENSE.t3",
  "public/assets",
  "public/push-worker.ts",
  "src",
  ":(exclude)src/theme-init.js",
  "scripts/source-build.ts",
  "scripts/client-build-source.ts",
  "vite.config.ts",
  "package.json",
  "package-lock.json",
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
