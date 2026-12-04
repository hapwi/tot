import { realpath } from "node:fs/promises";
import { projectGit } from "../../backend/packages/shared/src/projectGitSource.ts";

const applying = new Set<string>();
const commit = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const git = (cwd: string, ...args: string[]) => projectGit(cwd, ["--no-replace-objects", ...args], "");
const head = (cwd: string) => git(cwd, "rev-parse", "--verify", "HEAD^{commit}").then((value) => value.trim());
const dirty = (cwd: string) => git(cwd, "status", "--porcelain=v1", "--untracked-files=all")
  .then((value) => value.length > 0);

/** A worker resolves conflicts elsewhere. The main checkout can only advance, never resolve or reset. */
export async function applyLocalWorkerCommit(input: {
  root: string;
  worker: string;
  expectedBranch: string;
  expectedHead: string;
  workerCommit: string;
}, assertCurrent: () => void) {
  if (!input.expectedBranch.startsWith("refs/heads/") ||
      !commit.test(input.expectedHead) || !commit.test(input.workerCommit))
    throw new Error("Supply the destination's full local branch ref, expected HEAD, and exact worker commit.");
  const [root, worker] = await Promise.all([realpath(input.root), realpath(input.worker)]);
  if (root === worker) throw new Error("Choose a worker with its own checkout.");
  if (applying.has(root)) throw new Error("Another local integration is already applying to this checkout.");
  applying.add(root);
  try {
    const [rootGit, workerGit, branch, rootHead, workerHead, rootDirty, workerDirty] = await Promise.all([
      git(root, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      git(worker, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      git(root, "symbolic-ref", "-q", "HEAD").then((value) => value.trim()).catch(() => null),
      head(root), head(worker), dirty(root), dirty(worker),
    ]);
    if (await realpath(rootGit.trim()) !== await realpath(workerGit.trim()))
      throw new Error("The worker does not belong to this repository.");
    if (branch !== input.expectedBranch)
      throw new Error("The main checkout changed branches. Leave the result in the worker checkout.");
    if (rootDirty || workerDirty)
      throw new Error("A checkout has local edits. Nothing was applied. Preserve those edits and retry from committed work.");
    if (workerHead !== input.workerCommit)
      throw new Error("The worker checkout advanced. Verify its current commit and checks before applying.");
    if (rootHead === workerHead) return { status: "already-applied", branch, commit: workerHead };
    if (rootHead !== input.expectedHead)
      throw new Error("The main checkout advanced. Bring its new commit into the integration branch and rerun the affected checks.");
    const fastForward = await git(root, "merge-base", "--is-ancestor", rootHead, workerHead)
      .then(() => true, () => false);
    if (!fastForward)
      throw new Error("The result cannot fast-forward the main checkout. Resolve and check the integration in the worker checkout first.");
    assertCurrent();
    try {
      await git(root, "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", workerHead);
    } catch {
      throw new Error("Git refused to fast-forward the main checkout. Leave the verified result in the worker checkout and inspect the local blocker.");
    }
    return { status: "applied", branch, commit: workerHead };
  } finally {
    applying.delete(root);
  }
}
