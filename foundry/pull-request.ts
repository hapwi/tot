import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { projectGit as git, remoteBase } from "../backend/packages/shared/src/projectGitSource.ts";
import { parseGithubRemote } from "../src/github-deployment-history.ts";
import { commandEnvironment } from "../src/processes.ts";
import { matchingPreparedCommit, preparedTreeIsCurrent, type PreparedPublication } from "./publication.ts";

const execute = promisify(execFile);
type Github = (cwd: string, args: string[]) => Promise<unknown>;
const github: Github = async (cwd, args) => {
  const env = { ...commandEnvironment(), GH_PROMPT_DISABLED: "1", GH_HOST: "github.com" };
  const result = await execute("gh", ["api", "--hostname", "github.com", ...args], {
    cwd, env, timeout: 30000, maxBuffer: 256 * 1024,
  });
  return JSON.parse(result.stdout);
};

/** Publish only the stored full tree and its single pinned parent, never a worker's checkout. */
export async function pushPreparedReview(
  root: string, workspace: string, prep: PreparedPublication, title: string, guard: () => Promise<void>,
) {
  const target = await remoteBase(root);
  if (target.token !== prep.authorization?.token || target.commit !== prep.baseCommit ||
      target.branch !== prep.baseBranch)
    throw new Error("The default branch moved. Reconcile this review before opening its pull request.");
  const ref = "refs/heads/" + prep.branch;
  if (!(await preparedTreeIsCurrent(workspace, prep)))
    throw new Error("The prepared tree changed. Prepare the exact checked review again.");
  await guard();
  let commit = (await git(prep.path, ["rev-parse", "HEAD"])).trim();
  if (commit === prep.baseCommit) {
    commit = (await git(prep.path, [
      "-c", "user.name=Tot", "-c", "user.email=tot@users.noreply.github.com",
      "commit-tree", prep.tree, "-p", prep.baseCommit, "-m", title,
    ])).trim();
    await git(prep.path, ["update-ref", ref, commit, prep.baseCommit]);
  }
  if (!(await matchingPreparedCommit(prep, commit)))
    throw new Error("The prepared branch does not contain the exact reviewed commit.");
  const remoteHead = async () => (await git(root, ["ls-remote", "--refs", "--", target.url, ref]))
    .trim().split("\t")[0];
  const before = await remoteHead();
  if (before === commit) return commit;
  if (before) throw new Error("The remote review branch contains other changes. Tot did not overwrite it.");
  if ((await remoteBase(root)).token !== target.token)
    throw new Error("The default branch moved. Reconcile this review before opening its pull request.");
  await guard();
  try {
    await git(prep.path, ["push", "--force-with-lease=" + ref + ":", "--", target.url, commit + ":" + ref]);
  } catch {
    if (await remoteHead() !== commit)
      throw new Error("Could not push the exact review branch. Check the host's Git authentication and retry.");
  }
  if (await remoteHead() !== commit)
    throw new Error("The review branch was not confirmed on the remote.");
  return commit;
}

export async function openPreparedPullRequest(
  root: string, workspace: string, prep: PreparedPublication, title: string, body: string,
  privateOnly: boolean, guard: () => Promise<void>, callGithub = github,
) {
  const remote = await remoteBase(root);
  const repo = parseGithubRemote(remote.url);
  if (!repo || repo.fullName.toLowerCase() !== prep.repository?.toLowerCase() ||
      remote.token !== prep.authorization?.token)
    throw new Error("This action requires the checked review's unchanged GitHub repository and default branch.");
  const api = "repos/" + repo.fullName;
  const repository = await callGithub(root, [api]).catch(() => null) as
    { private?: boolean; full_name?: string; default_branch?: string } | null;
  if (!repository || repository.full_name?.toLowerCase() !== repo.fullName.toLowerCase() ||
      repository.default_branch !== prep.baseBranch ||
      typeof repository.private !== "boolean" || (privateOnly && !repository.private))
    throw new Error("Could not verify a permitted GitHub repository for this request.");
  const commit = await pushPreparedReview(root, workspace, prep, title, guard);
  const query = new URLSearchParams({ state: "all", head: repo.owner + ":" + prep.branch, base: prep.baseBranch });
  type Pull = { number?: number; html_url?: string; head?: { sha?: string }; merged_at?: string; merge_commit_sha?: string };
  const lookup = async () => {
    const rows = await callGithub(root, [api + "/pulls?" + query]).catch(() => null);
    if (!Array.isArray(rows)) throw new Error("Could not verify the existing GitHub pull request.");
    return rows[0] as Pull | undefined;
  };
  let pr = await lookup();
  if (!pr) {
    if ((await remoteBase(root)).token !== remote.token)
      throw new Error("The default branch moved after the push. Reconcile before opening a pull request.");
    await guard();
    try {
      pr = await callGithub(root, ["--method", "POST", api + "/pulls", "-f", "title=" + title,
        "-f", "body=" + body, "-f", "head=" + prep.branch, "-f", "base=" + prep.baseBranch]) as Pull;
    } catch {
      pr = await lookup();
      if (!pr) throw new Error("The review branch was pushed but GitHub did not confirm a pull request. Retry the same review.");
    }
  }
  const number = pr.number;
  const url = "https://github.com/" + repo.fullName + "/pull/" + number;
  if (!Number.isSafeInteger(number) || !number || number < 1 || pr.head?.sha !== commit ||
      pr.html_url?.toLowerCase() !== url.toLowerCase())
    throw new Error("GitHub did not confirm a pull request for the exact reviewed commit.");
  return { url, number, repository: repo.fullName, commit,
    mergeCommit: pr.merged_at ? pr.merge_commit_sha ?? null : null, checkedAt: new Date().toISOString() };
}
