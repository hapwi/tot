import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execute = promisify(execFile);
type Run = (command: string, args: string[]) => Promise<string>;

/** Only a selected delivered remote ref whose exact head was merged into the live default. */
export async function cleanupRemoteBranch(
  root: string,
  branch: string,
  expectedHead: string,
  assertCurrent: () => void,
  run: Run = async (command, args) =>
    (
      await execute(command, args, { cwd: root, timeout: 20000, maxBuffer: 1024 * 1024 })
    ).stdout.trim(),
) {
  if (
    !/^[a-f0-9]{40}$/.test(expectedHead) ||
    !branch ||
    branch.startsWith("-") ||
    /[\s~^:?*[\\]/.test(branch)
  )
    throw new Error("Choose an exact branch and inspected head.");
  const git = (...args: string[]) => run("git", ["--no-optional-locks", "-C", root, ...args]);
  const url = await git("remote", "get-url", "--push", "--all", "origin");
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  if (!match)
    throw new Error(
      "Remote cleanup requires a verified GitHub origin; other remotes are retained.",
    );
  const fetchUrl = await git("remote", "get-url", "origin");
  const fetchMatch = /^(?:https:\/\/github\.com\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?$/.exec(
    fetchUrl,
  );
  if (fetchMatch?.[1] !== match[1])
    throw new Error("Fetch and push destinations differ; remote branch retained.");
  const repo = match[1]!;
  const gh = (...args: string[]) => run("gh", [...args, "--repo", repo]);
  const advertised = await git("ls-remote", "--symref", "origin", "HEAD", `refs/heads/${branch}`);
  const main = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(advertised)?.[1];
  if (!main || main === branch) throw new Error("Preserve the live default branch.");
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
        "headRefOid,headRefName,baseRefName,isCrossRepository",
      ),
    );
    if (
      !pulls.some(
        (pr: {
          headRefOid: string;
          headRefName: string;
          baseRefName: string;
          isCrossRepository: boolean;
        }) =>
          pr.headRefOid === expectedHead &&
          pr.headRefName === branch &&
          pr.baseRefName === main &&
          pr.isCrossRepository === false,
      )
    )
      throw new Error("No exact merged PR into the default branch verifies this remote head.");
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
  assertCurrent();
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
