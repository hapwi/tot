import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** Advances an unused, existing default branch without changing any checkout or local commits. */
export async function syncLocalDefaultBranch(cwd: string, signal?: AbortSignal) {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  // A server started from a worker's Git environment must still use this project's repository.
  for (const name of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_NAMESPACE",
    "GIT_INDEX_FILE",
  ])
    delete env[name];
  const git = async (...args: string[]) =>
    (
      await exec("git", ["--no-optional-locks", ...args], {
        cwd,
        signal,
        timeout: 12_000,
        maxBuffer: 1024 * 1024,
        env,
      })
    ).stdout;
  // A plain folder, bare repository or registered subfolder cannot sync another checkout.
  const location = await git("rev-parse", "--is-inside-work-tree", "--show-prefix").catch(() => "");
  if (location.trim() !== "true") return "unavailable";
  const remotes = (await git("remote")).trim().split("\n").filter(Boolean);
  const remote = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : null;
  if (!remote) return "unavailable";
  const inventory = new Set((await git("worktree", "list", "--porcelain", "-z")).split("\0"));
  const refs = (await git("for-each-ref", "--format=%(refname)%09%(upstream)", "refs/heads")).split(
    "\n",
  );
  const eligible = new Set(
    refs.flatMap((row) => {
      const [local, tracking] = row.split("\t");
      return local.startsWith("refs/heads/") &&
        tracking === `refs/remotes/${remote}/${local.slice("refs/heads/".length)}`
        ? [local]
        : [];
    }),
  );
  if (!eligible.size) return "unavailable";
  if ([...eligible].every((ref) => inventory.has(`branch ${ref}`))) return "checked-out";
  // Read the advertised default, not a cached origin/HEAD that can survive a branch rename.
  const advertised = await git("ls-remote", "--symref", "--", remote, "HEAD");
  const branch = advertised.match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1];
  const tip = advertised.match(/^([a-f\d]{40}|[a-f\d]{64})\tHEAD$/m)?.[1];
  if (!branch || !tip) return "unavailable";
  const localRef = `refs/heads/${branch}`;
  const trackingRef = `refs/remotes/${remote}/${branch}`;
  if (inventory.has(`branch ${localRef}`)) return "checked-out";
  if (!eligible.has(localRef)) return "unavailable";

  const localTip = (await git("rev-parse", "--verify", localRef)).trim();
  const remoteTip = await git("rev-parse", "--verify", trackingRef).catch(() => "");
  const fetch = [
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-prune",
    "--no-auto-maintenance",
    "--no-recurse-submodules",
    "--no-write-fetch-head",
    "--refmap=",
    "--",
  ];
  if (remoteTip.trim() !== tip) await git(...fetch, remote, `+${localRef}:${trackingRef}`);
  const fetchedTip = (await git("rev-parse", "--verify", trackingRef)).trim();
  if (localTip === fetchedTip) return "current";
  const canFastForward = await git("merge-base", "--is-ancestor", localTip, fetchedTip).then(
    () => true,
    (error: { code?: number | string }) => {
      if (error.code === 1) return false;
      throw error;
    },
  );
  if (!canFastForward) return "local-commits";
  // A local, non-forced fetch enforces fast-forward at the write and also refuses any
  // branch checked out in a linked worktree, including one opened after the inventory.
  await git(...fetch, ".", `${fetchedTip}:${localRef}`);
  return "updated";
}
