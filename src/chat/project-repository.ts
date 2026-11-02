import { execFile } from "node:child_process";
import { mkdir, readdir } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const git = (root: string, args: string[]) => run("git", ["-C", root, ...args], { timeout: 30_000 });
const succeeds = (promise: Promise<unknown>) => promise.then(() => true, () => false);

/**
 * New writers branch a worktree from the project's committed HEAD, so a project folder needs a
 * Git repository with at least one commit. Gives a fresh or unversioned folder both, locally only:
 * nothing is pushed and an existing repository with history is left untouched.
 */
export async function ensureProjectRepository(root: string): Promise<"existing" | "initialized"> {
  await mkdir(root, { recursive: true });
  const inRepository = await succeeds(git(root, ["rev-parse", "--is-inside-work-tree"]));
  if (inRepository && (await succeeds(git(root, ["rev-parse", "--verify", "HEAD"])))) return "existing";
  if (!inRepository) await git(root, ["init", "-b", "main"]);
  const files = (await readdir(root)).filter((name) => name !== ".git");
  if (files.length) await git(root, ["add", "-A"]);
  const commit = ["commit", "--allow-empty", "--no-verify", "-m", "Initial commit"];
  try {
    await git(root, commit);
  } catch {
    // No Git identity on this host: record the first commit as Tot rather than blocking the project.
    await git(root, ["-c", "user.name=Tot", "-c", "user.email=tot@localhost", ...commit]);
  }
  return "initialized";
}
