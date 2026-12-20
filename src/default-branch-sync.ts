import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { projectGit, remoteBase } from "../backend/packages/shared/src/projectGitSource.ts";

const operations = [
  "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_START", "rebase-merge",
  "rebase-apply", "sequencer", "index.lock", "HEAD.lock",
];

/** Only advance a registered primary checkout. Never switch branches or apply local edits. */
export async function syncDefaultBranch(root: string, idle: () => Promise<boolean>): Promise<{
  status: string; branch?: string; commit?: string;
}> {
  if (!existsSync(join(root, ".git"))) return { status: "unmanaged" };
  const git = async (...args: string[]) =>
    (await projectGit(root, ["--no-replace-objects", ...args], "")).trim();
  // The backend already fetches on merge and on its power-aware schedule.
  // Only verify a live remote when its tracking ref can advance this checkout.
  const [top, dir, common, ref, tracking] = (await git("rev-parse", "--path-format=absolute",
    "--show-toplevel", "--git-dir", "--git-common-dir", "--symbolic-full-name", "HEAD", "@{upstream}")
    .catch(() => "")).split("\n");
  if (top !== await realpath(root) || !dir || dir !== common || !ref?.startsWith("refs/heads/") ||
      !tracking?.startsWith("refs/remotes/")) return { status: "unmanaged" };

  const branch = ref.slice("refs/heads/".length);
  const matches = async () => (await git("rev-parse", "--symbolic-full-name", "HEAD", "@{upstream}")) ===
    ref + "\n" + tracking;
  const head = () => git("rev-parse", "--verify", "HEAD^{commit}");
  const [before, commit] = (await git("rev-parse", ref, tracking)).split("\n");
  if (!before || !commit) return { status: "sync-unavailable" };
  const result = (status: string) => ({ status, branch, commit });
  if (!tracking.endsWith("/" + branch)) return result("other-branch");
  if (before === commit) return result("tracking-current");
  if (!await git("merge-base", "--is-ancestor", before, commit).then(() => true, () => false))
    return result("local-ahead-or-diverged");
  const target = await remoteBase(root);
  if (target.branch !== branch || tracking !== "refs/remotes/" + target.remote + "/" + branch)
    return result("other-branch");
  if (target.commit !== commit) return result("remote-moved");
  if (!await idle()) return result("busy");
  if (operations.some(name => existsSync(join(dir, name)))) return result("git-operation");
  if (await git("status", "--porcelain=v1", "--untracked-files=normal", "--ignore-submodules=none"))
    return result("local-edits");
  if (!(await matches()) || await head() !== before || await git("rev-parse", tracking) !== commit)
    return result("checkout-changed");
  await git("-c", "submodule.recurse=false", "merge", "--ff-only", "--no-autostash",
    "--no-overwrite-ignore", commit);
  return result(await matches() && await head() === commit &&
    await git("rev-parse", tracking) === commit ? "updated" : "verification-failed");
}
