import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function sourceIdentity() {
  const directory = fileURLToPath(new URL(".", import.meta.url));
  const digest = createHash("sha256");
  for (const name of readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.(?:js|ts|json|md)$/.test(name))
    .sort())
    digest.update(name + "\0").update(readFileSync(new URL(name, import.meta.url)));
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
    /* Installed source can be outside a Git checkout. The byte digest remains available. */
  }
  return { sourceCommit, sourceDirty, sourceDigest: digest.digest("hex") };
}
