import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execute = promisify(execFile);
type Run = (command: string, args: string[]) => Promise<string>;

const runIn = (root: string): Run => async (command, args) =>
  (await execute(command, args, { cwd: root, timeout: 20000, maxBuffer: 1024 * 1024 })).stdout.trim();

/** Verify fetch and push identify one GitHub repository without contacting the remote. */
export async function verifiedGitHubOrigin(root: string, run: Run = runIn(root)) {
  const git = (...args: string[]) => run("git", ["--no-optional-locks", "-C", root, ...args]);
  const pattern = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/;
  const repo = pattern.exec(await git("remote", "get-url", "--push", "--all", "origin"))?.[1];
  if (!repo)
    throw new Error("Remote cleanup requires a verified GitHub origin; other remotes are retained.");
  const fetchRepo = pattern.exec(await git("remote", "get-url", "origin"))?.[1];
  if (fetchRepo?.toLowerCase() !== repo.toLowerCase())
    throw new Error("Fetch and push destinations differ; remote branch retained.");
  return repo;
}

/** Only a selected delivered remote ref whose exact head was merged into the live default. */
export async function cleanupRemoteBranch(
  root: string,
  branch: string,
  expectedHead: string,
  assertCurrent: () => void | Promise<void>,
  run: Run = runIn(root),
  ownedRemoteRepository?: string,
) {
  if (
    !/^[a-f0-9]{40}$/.test(expectedHead) ||
    !branch ||
    branch.startsWith("-") ||
    /[\s~^:?*[\\]/.test(branch)
  )
    throw new Error("Choose an exact branch and inspected head.");
  const git = (...args: string[]) => run("git", ["--no-optional-locks", "-C", root, ...args]);
  const repo = await verifiedGitHubOrigin(root, run);
  if (ownedRemoteRepository !== undefined && ownedRemoteRepository !== repo.toLowerCase())
    throw new Error("The push destination changed after Tot created this branch.");
  const gh = (...args: string[]) => run("gh", [...args, "--repo", repo]);
  const advertised = await git("ls-remote", "--symref", "origin", "HEAD", `refs/heads/${branch}`);
  const main = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(advertised)?.[1];
  const defaultHead = /^([a-f0-9]{40})\tHEAD$/m.exec(advertised)?.[1];
  if (
    !main ||
    !defaultHead ||
    main === branch ||
    /^(?:(?:main|master)$|release(?:[/-]v?\d|$))/i.test(branch)
  )
    throw new Error("Preserve the live default and release branches.");
  const remoteHead = advertised
    .split("\n")
    .find((line) => line.endsWith(`\trefs/heads/${branch}`))
    ?.split("\t")[0];
  if (remoteHead && remoteHead !== expectedHead)
    throw new Error("Remote branch has new commits; retained.");
  if (remoteHead) {
    const pulls = JSON.parse(
      await gh(
        "pr",
        "list",
        "--state",
        "merged",
        "--head",
        branch,
        "--limit",
        "100",
        "--json",
        "headRefOid,headRefName,baseRefName,isCrossRepository,mergeCommit",
      ),
    );
    const pr = pulls.find(
      (pr: {
        headRefOid: string;
        headRefName: string;
        baseRefName: string;
        isCrossRepository: boolean;
        mergeCommit?: { oid: string };
      }) =>
        pr.headRefOid === expectedHead &&
        pr.headRefName === branch &&
        pr.baseRefName === main &&
        pr.isCrossRepository === false &&
        /^[a-f0-9]{40}$/.test(pr.mergeCommit?.oid ?? ""),
    );
    if (!pr)
      throw new Error("No exact merged PR into the default branch verifies this remote head.");
    await git("fetch", "--no-write-fetch-head", "--no-tags", "origin", `refs/heads/${main}`);
    await git("merge-base", "--is-ancestor", pr.mergeCommit.oid, defaultHead);
    const api = (...args: string[]) => run("gh", ["api", ...args]);
    const endpoint = `repos/${repo}/branches/${encodeURIComponent(branch)}`;
    const [protection, rules] = await Promise.all([
      api(endpoint).then(JSON.parse),
      api(`repos/${repo}/rules/branches/${encodeURIComponent(branch)}`).then(JSON.parse),
    ]);
    if (protection?.protected !== false || !Array.isArray(rules) || rules.length)
      throw new Error("Remote branch is protected, or protection could not be verified.");
    for (const selector of ["--base", "--head"])
      if (
        // A malformed gh --json result must throw and abort deletion; the cleanup caller retains the branch.
        // react-doctor-disable-next-line react-doctor/no-unsafe-json-parse
        JSON.parse(
          await gh(
            "pr",
            "list",
            "--state",
            "open",
            selector,
            branch,
            "--limit",
            "1",
            "--json",
            "number",
          ),
        ).length
      )
        throw new Error("An open PR still uses this branch; retained.");
  }
  const inventory = await git("worktree", "list", "--porcelain", "-z");
  if (inventory.split("\0").includes(`branch refs/heads/${branch}`))
    throw new Error("A checkout still uses this branch; retained.");
  if (
    (await git("for-each-ref", "--format=%(refname)", `refs/heads/${branch}`))
      .split("\n")
      .includes(`refs/heads/${branch}`)
  )
    throw new Error("Complete native local branch cleanup first.");
  if (
    remoteHead &&
    (await git("ls-remote", "--symref", "origin", "HEAD", `refs/heads/${branch}`)) !== advertised
  )
    throw new Error("Default branch or remote ref changed during cleanup.");
  await assertCurrent();
  if (remoteHead)
    await git(
      "push",
      "origin",
      `--force-with-lease=refs/heads/${branch}:${expectedHead}`,
      `:refs/heads/${branch}`,
    );
  if ((await git("ls-remote", "--heads", "origin", `refs/heads/${branch}`)).trim())
    throw new Error("Remote ref removal is not confirmed.");
  return { status: remoteHead ? "removed" : "absent", branch, expectedHead, repository: repo };
}
