import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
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
