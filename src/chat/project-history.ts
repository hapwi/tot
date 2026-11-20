import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Worktrees branch from committed HEAD. A folder that is not a Git repository, or has no commit
 * yet, has nothing to branch from, so work runs in the folder itself, as T3 Code does locally.
 */
export async function hasCommittedHistory(root: string): Promise<boolean> {
  // A folder that is not on this host cannot be inspected here; keep the normal worktree route.
  if (!existsSync(root)) return true;
  return run("git", ["-C", root, "rev-parse", "--verify", "--quiet", "HEAD"], {
    timeout: 15_000,
  }).then(
    () => true,
    () => false,
  );
}

/** An automatic worktree must contain the project's source, including local edits. */
export async function canIsolateProject(root: string): Promise<boolean> {
  if (!existsSync(root)) return true; // External folders are inspected by their own host.
  if (!(await hasCommittedHistory(root))) return false;
  try {
    const tree = await run("git", ["-C", root, "ls-tree", "HEAD"], { timeout: 15_000 });
    if (!tree.stdout.trim()) return false;
    const status = await run(
      "git",
      ["-C", root, "status", "--porcelain", "--untracked-files=normal"],
      { timeout: 15_000 },
    );
    return !status.stdout.trim();
  } catch {
    return false;
  }
}

/** True when the worker environment is Tot's own backend on this host, where its folders are local. */
export function isLocalEnvironment(
  chat: { rpc: { runtime(): { environmentId?: string | undefined } } },
  environmentId: string | undefined,
): boolean {
  try {
    return !!environmentId && chat.rpc.runtime().environmentId === environmentId;
  } catch {
    return false;
  }
}

type ExistingWorktree = { type: "existing_worktree"; worktreePath: string; branch: string };

/**
 * A request to reuse a checkout that already holds a writer's changes. Coordinators have named it
 * `kind: "existing"` and `path`, so those spellings resolve to the same binding.
 */
function existingWorktreeRequest(value: unknown): { path: string; branch?: string } | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const tag = record.type ?? record.kind;
  if (tag !== "existing_worktree" && tag !== "existing") return null;
  const path = record.worktreePath ?? record.path;
  if (typeof path !== "string" || !path.startsWith("/"))
    throw new Error("Name the existing worktree by its absolute worktreePath.");
  if (record.branch != null && (typeof record.branch !== "string" || !record.branch))
    throw new Error("The existing worktree's branch must be its exact branch name.");
  return { path, ...(typeof record.branch === "string" ? { branch: record.branch } : {}) };
}

/**
 * Binds new work to a checkout that already holds a writer's uncommitted changes. The path must be
 * one of this project's linked git worktrees, never the project checkout itself, and the branch
 * comes from git so writer reservations recognise the checkout. Returns null for other strategies.
 */
export async function existingWorktreeBinding(
  root: string,
  value: unknown,
): Promise<ExistingWorktree | null> {
  const request = existingWorktreeRequest(value);
  if (!request) return null;
  const target = await realpath(request.path).catch(() => null);
  if (!target) throw new Error("The requested worktree is no longer available.");
  let listing: string;
  try {
    listing = (
      await run("git", ["-C", root, "worktree", "list", "--porcelain", "-z"], { timeout: 15_000 })
    ).stdout;
  } catch {
    throw new Error("The project's worktrees could not be read, so the checkout is unverified.");
  }
  const entries = listing.split("\0\0").map((block) => block.split("\0"));
  const entry = entries.find((fields) => fields[0] === `worktree ${target}`);
  if (!entry || entry.some((field) => field.startsWith("prunable")))
    throw new Error(
      "worktreePath must be one of this project's git worktrees. Check the task's checkout with tot_tasks.",
    );
  if (entry === entries[0] || target === (await realpath(root)))
    throw new Error(
      'That is the project checkout itself. Use workspaceStrategy {type:"root"} for it.',
    );
  const prefix = "branch refs/heads/";
  const branch = entry.find((field) => field.startsWith(prefix))?.slice(prefix.length);
  if (!branch)
    throw new Error(
      "The existing worktree has no branch checked out, so its writer is unverified.",
    );
  if (request.branch && request.branch !== branch)
    throw new Error(`The existing worktree is on branch ${branch}, not ${request.branch}.`);
  // Git can retain a worktree entry after its folder is deleted or replaced.
  const commonDir = async (cwd: string) => {
    const result = await run(
      "git",
      ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { timeout: 15_000 },
    );
    return realpath(result.stdout.trimEnd());
  };
  const [projectGit, checkoutGit] = await Promise.all([commonDir(root), commonDir(target)]).catch(
    () => [null, null],
  );
  if (!checkoutGit || checkoutGit !== projectGit)
    throw new Error("The checkout no longer belongs to this project's git worktrees.");
  return { type: "existing_worktree", worktreePath: target, branch };
}
