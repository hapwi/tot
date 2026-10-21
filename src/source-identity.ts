import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

export function sourceIdentity(root = fileURLToPath(new URL("../", import.meta.url))) {
  const directory = join(root, "src");
  const digest = createHash("sha256");
  for (const name of readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.(?:js|ts|json|md)$/.test(name))
    .sort())
    digest.update(name + "\0").update(readFileSync(join(directory, name)));
  const sourceDigest = digest.digest("hex");
  try {
    const release = JSON.parse(readFileSync(join(root, "tot-host-release.json"), "utf8"));
    const metadata = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (
      release.product === "Tot" &&
      release.version === metadata.version &&
      /^[a-f0-9]{40}$/.test(release.sourceCommit)
    )
      return {
        sourceCommit: release.sourceCommit as string,
        sourceDirty: release.sourceDigest !== sourceDigest,
        sourceDigest,
      };
  } catch {
    /* Development and unmanaged source use Git when it is available. */
  }
  let sourceCommit = null,
    sourceDirty = null;
  try {
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: directory,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    sourceCommit = git("rev-parse", "HEAD");
    sourceDirty = Boolean(git("status", "--porcelain", "--untracked-files=normal"));
  } catch {
    /* Unmanaged installs retain the byte digest without claiming a source commit. */
  }
  return { sourceCommit, sourceDirty, sourceDigest };
}
