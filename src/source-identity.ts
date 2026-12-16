import { createHash } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";

/** Fast commit lookup without hashing every source file or spawning git. */
export function sourceCommitOnly(root = fileURLToPath(new URL("../", import.meta.url))): string | null {
  try {
    const release = JSON.parse(readFileSync(join(root, "tot-host-release.json"), "utf8"));
    const metadata = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (
      release.product === "Tot" &&
      release.version === metadata.version &&
      /^[a-f0-9]{40}$/.test(release.sourceCommit)
    )
      return release.sourceCommit as string;
  } catch {
    /* Fall through to reading git HEAD directly. */
  }
  try {
    let gitDir = join(root, ".git");
    const st = statSync(gitDir);
    if (st.isFile()) {
      const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, "utf8"));
      if (!match) return null;
      gitDir = resolve(root, match[1].trim());
    }
    const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    if (/^[a-f0-9]{40}$/.test(head)) return head;
    const refMatch = /^ref:\s*(.+)$/.exec(head);
    if (!refMatch) return null;
    const ref = refMatch[1].trim();
    const commonDir = (() => {
      try {
        return resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim());
      } catch {
        return gitDir;
      }
    })();
    for (const base of [gitDir, commonDir]) {
      try {
        const sha = readFileSync(join(base, ref), "utf8").trim();
        if (/^[a-f0-9]{40}$/.test(sha)) return sha;
      } catch {}
    }
    try {
      const packed = readFileSync(join(commonDir, "packed-refs"), "utf8");
      for (const line of packed.split("\n")) {
        if (line.startsWith("#") || line.startsWith("^")) continue;
        const [sha, name] = line.trim().split(/\s+/);
        if (name === ref && sha && /^[a-f0-9]{40}$/.test(sha)) return sha;
      }
    } catch {}
  } catch {}
  return null;
}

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
  let sourceCommit: string | null = sourceCommitOnly(root),
    sourceDirty = null;
  try {
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: directory,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    sourceCommit ??= git("rev-parse", "HEAD");
    sourceDirty = Boolean(git("status", "--porcelain", "--untracked-files=normal"));
  } catch {
    /* Unmanaged installs retain the byte digest without claiming a source commit. */
  }
  return { sourceCommit, sourceDirty, sourceDigest };
}

export async function sourceIdentityAsync(
  root = fileURLToPath(new URL("../", import.meta.url)),
): Promise<{ sourceCommit: string | null; sourceDirty: boolean | null; sourceDigest: string }> {
  const directory = join(root, "src");
  const digest = createHash("sha256");
  const names = (await readdir(directory, { recursive: true, encoding: "utf8" }))
    .filter((name) => /\.(?:js|ts|json|md)$/.test(name))
    .sort();
  const contents = await Promise.all(names.map((name) => readFile(join(directory, name))));
  for (let i = 0; i < names.length; i++) digest.update(names[i]! + "\0").update(contents[i]!);
  const sourceDigest = digest.digest("hex");
  try {
    const [releaseRaw, metaRaw] = await Promise.all([
      readFile(join(root, "tot-host-release.json"), "utf8"),
      readFile(join(root, "package.json"), "utf8"),
    ]);
    const release = JSON.parse(releaseRaw);
    const metadata = JSON.parse(metaRaw);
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
  let sourceCommit: string | null = sourceCommitOnly(root);
  let sourceDirty: boolean | null = null;
  try {
    const git = (args: string[]) =>
      new Promise<string>((resolvePromise, rejectPromise) => {
        execFile("git", args, { cwd: directory, encoding: "utf8" }, (err, stdout) =>
          err ? rejectPromise(err) : resolvePromise(stdout.trim()),
        );
      });
    sourceCommit ??= await git(["rev-parse", "HEAD"]);
    sourceDirty = Boolean(await git(["status", "--porcelain", "--untracked-files=normal"]));
  } catch {
    /* Unmanaged installs retain the byte digest without claiming a source commit. */
  }
  return { sourceCommit, sourceDirty, sourceDigest };
}
