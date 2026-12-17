// @effect-diagnostics-next-line nodeBuiltinImport:off -- This Promise API forwards AbortSignal to Git and preserves its exit code.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** Refreshes only the remote-tracking ref. Local branches and checkouts belong to the user. */
export async function refreshDefaultTrackingRef(cwd: string, signal?: AbortSignal) {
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
      await exec("git", ["--no-optional-locks", "-c", "core.hooksPath=/dev/null", ...args], {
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
  const refs = (await git("for-each-ref", "--format=%(refname)%09%(upstream)", "refs/heads")).split(
    "\n",
  );
  const eligible = new Set(
    refs.flatMap((row) => {
      const [local = "", tracking] = row.split("\t");
      return local.startsWith("refs/heads/") &&
        tracking === `refs/remotes/${remote}/${local.slice("refs/heads/".length)}`
        ? [local]
        : [];
    }),
  );
  if (!eligible.size) return "unavailable";
  // Read the advertised default, not a cached origin/HEAD that can survive a branch rename.
  const advertised = await git("ls-remote", "--symref", "--", remote, "HEAD");
  const branch = advertised.match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1];
  const tip = advertised.match(/^([a-f\d]{40}|[a-f\d]{64})\tHEAD$/m)?.[1];
  if (!branch || !tip) return "unavailable";
  const localRef = `refs/heads/${branch}`;
  const trackingRef = `refs/remotes/${remote}/${branch}`;
  if (!eligible.has(localRef)) return "unavailable";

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
  const localTip = (await git("rev-parse", "--verify", localRef)).trim();
  const fetchedTip = (await git("rev-parse", "--verify", trackingRef)).trim();
  if (localTip === fetchedTip) return "current";
  const [ahead, behind] = (await git("rev-list", "--left-right", "--count", localTip + "..." + fetchedTip))
    .trim().split(/\s+/).map(Number);
  return ahead && behind ? "diverged" : ahead ? "ahead" : "behind";
}
