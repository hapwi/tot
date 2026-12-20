import { isRecord } from "../shared/json.ts";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Worktrees need committed history. A folder that is not a Git repository, or has no commit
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

/** A clean or explicitly selected snapshot must contain real committed source. */
export async function hasCommittedSource(root: string): Promise<boolean> {
  if (!existsSync(root)) return true;
  return run("git", ["-C", root, "ls-tree", "HEAD"], { timeout: 15_000 }).then(
    ({ stdout }) => Boolean(stdout.trim()),
    () => false,
  );
}

/** A checkout-based snapshot must include the local source unless a specific base was selected. */
export async function canIsolateProject(root: string, strategy?: unknown): Promise<boolean> {
  if (!existsSync(root)) return true; // External folders are inspected by their own host.
  // An explicit branch or commit is independent of uncommitted changes in the project checkout.
  if (
    isRecord(strategy) &&
    strategy.type === "worktree" &&
    typeof strategy.baseRef === "string" &&
    (strategy.baseRef !== "HEAD" || typeof strategy.startFromOrigin === "boolean")
  ) {
    const baseRef = strategy.baseRef;
    const git = (args: string[]) => run("git", ["-C", root, ...args], { timeout: 15_000 });
    if (strategy.startFromOrigin === true) {
      try {
        const branch = `refs/heads/${baseRef}`;
        await git(["check-ref-format", branch]);
        await git(["ls-remote", "--exit-code", "--heads", "origin", branch]);
      } catch {
        throw new Error("The selected branch could not be verified on origin.");
      }
      return true;
    }
    const ref = await git(["rev-parse", "--verify", "--end-of-options", `${baseRef}^{commit}`]).then(
      ({ stdout }) => stdout.trim(),
      () => {
        throw new Error("The selected local branch or commit is unavailable.");
      },
    );
    const tree = await git(["ls-tree", ref]);
    if (!tree.stdout.trim())
      throw new Error("The selected local commit contains no source files.");
    return true;
  }
  if (!(await hasCommittedSource(root))) return false;
  try {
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

/** Independent remote work does not depend on the contents of the current checkout.
 * Keep local-only projects in place when their source cannot be isolated safely. */
export async function automaticWriterBase(root: string) {
  if (!existsSync(root)) return { baseRef: "HEAD", offline: false };
  if (!(await hasCommittedHistory(root))) return null;
  const remotes = await run("git", ["-C", root, "remote"], { timeout: 5000 })
    .then(({ stdout }) => stdout.trim().split("\n"), () => []);
  if (!remotes.includes("origin") && !(await canIsolateProject(root))) return null;
  const base = await independentWriterBase(root, remotes);
  const { stdout } = await run("git", ["-C", root, "ls-tree", base.baseRef], { timeout: 5000 });
  return stdout.trim() ? base : null;
}

/** Pin the advertised default without modifying the user's checkout. Only for independent work. */
export async function independentWriterBase(root: string, knownRemotes?: string[]) {
  const git = async (...args: string[]) => (await run("git", ["-C", root, ...args], {
    timeout: 5000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  })).stdout.trim();
  const commit = (ref: string) =>
    git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").catch(() => null);
  const remotes = knownRemotes ?? (await git("remote")).split("\n");
  if (!remotes.includes("origin")) return { baseRef: (await commit("refs/heads/main")) ?? "HEAD", offline: false };
  const advertised = await git("ls-remote", "--symref", "origin", "HEAD").catch(() => "");
  const branch = advertised.match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1];
  const head = advertised.match(/^([a-f0-9]{40,64})\tHEAD$/m)?.[1];
  const ref = branch ? "refs/remotes/origin/" + branch : "refs/remotes/origin/HEAD";
  let baseRef = await commit(ref);
  if (branch && head && baseRef !== head) {
    const fetched = await git("fetch", "--no-tags", "origin", "refs/heads/" + branch + ":" + ref)
      .then(() => true, () => false);
    if (fetched) baseRef = await commit(ref);
  }
  if (!baseRef) throw new Error("No recorded origin default is available. Reconnect or select an explicit base.");
  return { baseRef, offline: !branch || head !== baseRef };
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

const strategyTags = new Set(["root", "worktree", "existing_worktree", "existing"]);

/**
 * Coordinators have named the strategy as a bare string, with its checkout, branch or base beside
 * it as launch arguments. Fold those into one strategy object so the verified binding sees the
 * named worktree, and drop the loose fields so they never reach T3 beside a different strategy.
 */
export function foldWorkspaceArguments(args: Record<string, unknown>): void {
  const value = args.workspaceStrategy;
  if (value == null && args.worktreePath == null) return;
  const strategy: Record<string, unknown> =
    value == null
      ? { type: "existing_worktree" }
      : typeof value === "string"
        ? { type: value }
        : typeof value === "object"
          ? { ...value }
          : {};
  const type = strategy.type ?? strategy.kind;
  if (typeof type !== "string" || !strategyTags.has(type))
    throw new Error(
      'workspaceStrategy must be {type:"existing_worktree", worktreePath}, {type:"worktree", baseRef} or {type:"root"}.',
    );
  for (const key of ["worktreePath", "branch", "baseRef", "startFromOrigin"]) {
    const field = args[key];
    if (field === undefined) continue;
    const nested = strategy[key] ?? (key === "worktreePath" ? strategy.path : undefined);
    if (nested !== undefined && nested !== field)
      throw new Error(
        `The launch names two different values for ${key}. Use one checkout binding.`,
      );
    strategy[key] = field;
    delete args[key];
  }
  if (strategy.worktreePath != null && type !== "existing" && type !== "existing_worktree")
    throw new Error("Use an existing worktree strategy with a worktreePath.");
  args.workspaceStrategy = strategy;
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
      "worktreePath must be one of this project's git worktrees. Check the owning worker's checkout with tot_work.",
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
