import { parseGithubRemote } from "../src/github-deployment-history.ts";
import { projectGit as git, remoteBase } from "../backend/packages/shared/src/projectGitSource.ts";
import { randomUUID } from "node:crypto";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../src/store.ts";
import { exportPatch, gitFileOid, snapshotRecord } from "./snapshots.ts";

export async function publicationStatus(root: string) {
  const { url: _url, ...remote } = await remoteBase(root);
  const readRef = async (ref: string) => {
    try {
      return (await git(root, ["rev-parse", "--verify", ref])).trim();
    } catch {
      return null;
    }
  };
  const localDefault = await readRef("refs/heads/" + remote.branch);
  return {
    ...remote,
    localDefault,
    tracking: await readRef("refs/remotes/" + remote.remote + "/" + remote.branch),
    localMatchesRemote: localDefault === remote.commit,
  };
}
export async function preparePublication(
  store: Store,
  root: string,
  workspace: string,
  base: string,
  head: string,
  token: unknown,
  selectedPaths?: string[],
  revalidate = () => {},
  approvedSnapshot?: string,
) {
  const target = await remoteBase(root);
  if (token !== target.token)
    throw new Error(
      "The publication base changed. Review publication-status and its current token.",
    );
  const branch = "tot/review-" + randomUUID(),
    final = join(workspace, branch.slice(4));
  const temp = mkdtempSync(join(workspace, ".preparing-"));
  let patch: string | undefined;
  try {
    await git(temp, [
      "init",
      "-q",
      "-b",
      branch,
      "--object-format=" + (target.commit.length === 64 ? "sha256" : "sha1"),
    ]);
    await git(temp, ["config", "core.hooksPath", "/dev/null"]);
    await git(temp, ["remote", "add", "origin", target.url]);
    await git(temp, ["config", "remote.origin.push", `refs/heads/${branch}:refs/heads/${branch}`]);
    await git(temp, [
      "fetch",
      "--no-tags",
      "--no-recurse-submodules",
      "--no-write-fetch-head",
      "--",
      "origin",
      `refs/heads/${target.branch}:refs/remotes/origin/${target.branch}`,
    ]);
    if (
      (await git(temp, ["rev-parse", "refs/remotes/origin/" + target.branch])).trim() !==
      target.commit
    )
      throw new Error(
        "Remote moved during preparation. Read publication-status and review the new base.",
      );
    await git(temp, ["checkout", "-q", "--no-track", "-B", branch, target.commit]);
    const before = snapshotRecord(store, base);
    const paths = new Map(
      (await git(temp, ["ls-files", "--stage", "-z"]))
        .split("\0")
        .filter(Boolean)
        .map((entry) => {
          const pos = entry.indexOf("\t");
          return [entry.slice(pos + 1), entry.slice(0, pos).split(" ")] as const;
        }),
    );
    const imported = new Set(before.files.map((file) => file.path));
    const selected = selectedPaths && new Set(selectedPaths);
    const approved =
      approvedSnapshot &&
      new Map(snapshotRecord(store, approvedSnapshot).files.map((f) => [f.path, f]));
    const algorithm = target.commit.length === 64 ? "sha256" : "sha1";
    const matches = (
      entry: string[] | undefined,
      file: (typeof before.files)[number] | undefined,
    ) =>
      file
        ? entry?.[0] === (file.mode & 0o111 ? "100755" : "100644") &&
          entry[1] === gitFileOid(store, file.blob, algorithm)
        : !entry;
    for (const file of before.files) {
      const entry = paths.get(file.path);
      if (matches(entry, file)) continue;
      // Another reviewed group can land first. Accept its exact approved bytes only.
      if (
        approved &&
        selected &&
        !selected.has(file.path) &&
        matches(entry, approved.get(file.path))
      )
        continue;
      throw new Error(
        "Publication conflict in " + file.path + ". Reconcile the changed preview base.",
      );
    }
    if (approved)
      for (const file of approved.values()) {
        if (
          !imported.has(file.path) &&
          !selected?.has(file.path) &&
          paths.has(file.path) &&
          !matches(paths.get(file.path), file)
        )
          throw new Error(
            "Publication conflict in " +
              file.path +
              ". Remote contents differ from the approved sibling group.",
          );
      }
    for (const file of snapshotRecord(store, head).files)
      if (!imported.has(file.path) && paths.has(file.path))
        throw new Error(
          "Publication conflict in " + file.path + ". The remote already contains that path.",
        );
    patch = exportPatch(store, base, head, workspace);
    await git(temp, ["apply", "--check", "--index", "--", patch]);
    await git(temp, ["apply", "--index", "--", patch]);
    if ((await remoteBase(root)).token !== token)
      throw new Error("Remote moved during preparation. Recheck the base before publication.");
    const tree = (await git(temp, ["write-tree"])).trim();
    revalidate();
    renameSync(temp, final);
    return {
      path: final,
      tree,
      repository: parseGithubRemote(target.url)?.fullName ?? null,
      branch,
      baseCommit: target.commit,
      baseBranch: target.branch,
      snapshot: head,
    };
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    if (
      error instanceof Error &&
      /^(Publication conflict|Remote moved|Cannot verify)/.test(error.message)
    )
      throw error;
    throw new Error(
      "Could not prepare the reviewed patch on the selected remote base. The workspace snapshot is retained.",
    );
  } finally {
    if (patch) rmSync(patch, { force: true });
  }
}

export type PreparedPublication = Awaited<ReturnType<typeof preparePublication>> & {
  preview?: { snapshot: string; version: number; approvedAt: string; groups: string[] };
};
/** A branch name alone does not identify which changes were published. */
export async function matchingPreparedCommit(prep: PreparedPublication, commit: string) {
  if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(commit)) return false;
  try {
    const metadata = (await git(prep.path, ["show", "-s", "--format=%P%n%T", commit])).trim();
    return metadata === prep.baseCommit + "\n" + prep.tree;
  } catch {
    return false;
  }
}
