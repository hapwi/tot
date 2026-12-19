// @effect-diagnostics nodeBuiltinImport:off - Repository helpers also run directly in the Node host without an Effect runtime.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
export async function projectGit(cwd: string, args: string[], protocols = "file:https:ssh") {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: protocols };
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_") && !["GIT_TERMINAL_PROMPT", "GIT_ALLOW_PROTOCOL"].includes(key))
      delete (env as NodeJS.ProcessEnv)[key];
  }
  // Never expose credential-bearing transport errors in the project thread.
  return (
    await execute("git", ["--no-optional-locks", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 30000,
      maxBuffer: 32 * 1024 * 1024,
    })
  ).stdout;
}
async function readRemoteBase(root: string, forPublication: boolean) {
  try {
    const remotes = (await projectGit(root, ["remote"])).trim().split("\n").filter(Boolean);
    const remote = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0]! : "";
    if (!remotes.length) return null;
    if (!remote || (forPublication && (await projectGit(root, ["rev-parse", "--show-prefix"])).trim())) throw Error();
    let url = (await projectGit(root, ["remote", "get-url", "--", remote])).trim();
    if (!isAbsolute(url) && !url.includes(":")) url = resolve(root, url);
    const protocols = forPublication ? "file:https:ssh" : "file:https:http:ssh:git";
    const refs = await projectGit(root, ["ls-remote", "--symref", "--", remote, "HEAD"], protocols);
    if (!refs.trim() && !forPublication && !(await projectGit(root, ["ls-remote", "--heads", "--", remote], protocols)).trim())
      return null;
    const branch = refs.match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1];
    const commit = refs.match(/^([0-9a-f]{40}|[0-9a-f]{64})\tHEAD$/m)?.[1];
    if (!branch || !commit) throw Error();
    const token = createHash("sha256")
      .update(JSON.stringify([remote, url, branch, commit]))
      .digest("hex");
    return { url, remote, branch, commit, token };
  } catch {
    throw new Error(
      "Cannot verify the registered project's live default branch. Check the remote and retry.",
    );
  }
}
export async function remoteBase(root: string) {
  const target = await readRemoteBase(root, true);
  if (!target) throw new Error("No project remote is configured.");
  return target;
}

/** Pin new development work to the advertised commit without moving any checkout or branch. */
export async function freshProjectCommit(root: string) {
  const target = await readRemoteBase(root, false);
  if (!target) return null;
  try {
    await projectGit(root, ["--no-replace-objects", "cat-file", "-e", target.commit + "^{commit}"]);
  } catch {
    try {
      await projectGit(root, ["fetch", "--no-tags", "--no-write-fetch-head", "--refmap=", "--", target.remote, target.commit], "file:https:http:ssh:git");
    } catch {
      throw new Error("Could not fetch the verified project commit " + target.commit + ". Retry when the remote is available.");
    }
  }
  return target.commit;
}

export async function localMain(root: string) {
  const sha = (await projectGit(root, ["rev-parse", "--verify", "refs/heads/main^{commit}"], "")).trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) throw new Error("Local main is unavailable.");
  return sha;
}
