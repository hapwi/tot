import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { commandEnvironment } from "./processes.ts";
import { parseGithubRemote } from "./github-deployment-history.ts";

const execute = promisify(execFile);
const commitPattern = /^[a-f0-9]{40,64}$/;

export const projectStatusTool = {
  name: "tot_project_status",
  description:
    "Check the registered checkout, local default branch and its remote. Set includeWorktrees for cleanup or local-work audits. GitHub PRs here are a five-item sample. Use tot_pull_requests for PR inventories and historical merge reports. Set production when asked what shipped or is live to check releases and production deployment records. Returned deployment metadata verifies a commit, while live feature settings need their own read when they matter.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      projectId: { type: "string", description: "Exact Tot project ID from worker_t3_project_list." },
      localOnly: { type: "boolean", description: "Use only when the question is solely about local changes." },
      includeWorktrees: {
        type: "boolean",
        description: "Read Git status in each linked checkout for a local-work or cleanup audit. Dirty files alone do not prove an active owner.",
      },
      production: { type: "boolean", description: "Check publication and production when asked what shipped or is live." },
    },
    required: ["projectId"],
  },
} as const;

export async function readProjectStatus(
  cwd: string,
  options: { localOnly?: boolean; production?: boolean; includeWorktrees?: boolean } = {},
) {
  const env = {
    ...commandEnvironment(),
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "file:git:http:https:ssh",
    GH_PROMPT_DISABLED: "1",
  };
  async function read(bin: "git" | "gh", args: string[], directory = cwd) {
    try {
      const { stdout } = await execute(bin, args, { cwd: directory, env, timeout: 8_000, maxBuffer: 256_000 });
      return stdout;
    } catch {
      // Command errors can contain credential-bearing remote addresses. Return only scoped results.
      return null;
    }
  }
  async function json<T>(args: string[]): Promise<T | null> {
    const value = await read("gh", args);
    try { return value === null ? null : JSON.parse(value) as T; }
    catch { return null; }
  }
  const git = (...args: string[]) => read("git", args);
  const statusArgs = ["status", "--porcelain=v1", "-z", "--untracked-files=normal"];
  const [workingTree, head, branch, worktrees, commits] = await Promise.all([
    git(...statusArgs),
    git("rev-parse", "--verify", "HEAD"),
    git("symbolic-ref", "--quiet", "--short", "HEAD"),
    git("worktree", "list", "--porcelain", "-z"),
    git("log", "-5", "--format=%H%x09%cs%x09%s"),
  ]);
  const inventory =
    worktrees?.split("\0\0").flatMap((record) => {
      const [location, ...fields] = record.split("\0");
      if (!location?.startsWith("worktree ")) return [];
      const field = (prefix: string) =>
        fields.find((value) => value.startsWith(prefix))?.slice(prefix.length) ?? null;
      return [{
        path: location.slice("worktree ".length),
        branch: field("branch refs/heads/"),
        commit: field("HEAD "),
        prunable: fields.some((value) => value === "prunable" || value.startsWith("prunable ")),
      }];
    }) ?? null;
  const checkout = workingTree === null ? null : {
    commit: head?.trim() ?? null,
    branch: branch?.trim() ?? null,
    clean: workingTree.length === 0,
    worktreeCount: inventory?.length ?? null,
    recentCommits: commits?.trim().split("\n").filter(Boolean) ?? [],
  };
  const worktreeStatus: Array<NonNullable<typeof inventory>[number] & { clean: boolean | null }> = [];
  // Bound concurrent reads on large projects. Report what wasn't inspected instead of implying
  // an omitted or unreachable worktree is clean.
  const limit = 32;
  if (options.includeWorktrees && inventory) {
    for (let offset = 0; offset < Math.min(inventory.length, limit); offset += 4) {
      const batch = await Promise.all(inventory.slice(offset, offset + 4).map(async (entry) => {
        const status = entry.prunable
          ? null
          : entry.path === cwd
            ? workingTree
            : await read("git", statusArgs, entry.path);
        return { ...entry, clean: status === null ? null : status.length === 0 };
      }));
      worktreeStatus.push(...batch);
    }
  }
  const local = {
    checkedAt: new Date().toISOString(),
    checkout,
    ...(options.includeWorktrees && {
      worktrees: inventory ? worktreeStatus : null,
      worktreesNotInspected: inventory ? Math.max(0, inventory.length - limit) : null,
    }),
  };
  if (!checkout || options.localOnly) return local;

  const remotes = (await git("remote"))?.trim().split("\n").filter(Boolean) ?? [];
  const remoteName = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : null;
  if (!remoteName) return { ...local, remote: null, remoteIssue: remotes.length ? "Multiple remotes without an origin." : "No Git remote configured." };
  const [address, refs] = await Promise.all([
    git("remote", "get-url", "--", remoteName),
    git("ls-remote", "--symref", "--", remoteName, "HEAD"),
  ]);
  // Match the registered remote only. Leave arbitrary paths and URL userinfo out of the result.
  const github = address ? parseGithubRemote(address)?.fullName : undefined;
  const remoteBranch = refs?.match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1];
  const remoteCommit = refs?.match(/^([a-f0-9]{40,64})\tHEAD$/m)?.[1];
  const remote = remoteBranch && remoteCommit ? { branch: remoteBranch, commit: remoteCommit } : github
    ? await json<{ defaultBranchRef: { name: string; target: { oid: string } } | null }>(
      ["repo", "view", github, "--json", "defaultBranchRef"],
    ).then((result) => {
      const ref = result?.defaultBranchRef;
      return ref && commitPattern.test(ref.target.oid) ? { branch: ref.name, commit: ref.target.oid } : null;
    })
    : null;
  const localDefault = remote
    ? (await git("rev-parse", "--verify", `refs/heads/${remote.branch}`))?.trim() ?? null
    : null;
  const result = {
    ...local,
    remoteName,
    remote,
    matchesRemote: remote && head ? remote.commit === head.trim() : null,
    localDefault: remote && {
      branch: remote.branch,
      commit: localDefault,
      matchesRemote: localDefault ? localDefault === remote.commit : null,
    },
  };
  if (!github) return result;

  const fields = "number,title,url,mergedAt,mergeCommit,isDraft";
  const merged = remote
    ? json(["pr", "list", "--repo", github, "--state", "merged", "--base", remote.branch, "--limit", "5", "--json", fields])
    : Promise.resolve(null);
  const open = json(["pr", "list", "--repo", github, "--state", "open", "--limit", "5", "--json", fields]);
  const production = options.production ? readProduction(github, json) : Promise.resolve(undefined);
  const [recentMergedPRs, openPRs, delivery] = await Promise.all([merged, open, production]);
  return { ...result, repository: github, recentMergedPRs, openPRs, delivery };
}

async function readProduction(
  repo: string,
  json: <T>(args: string[]) => Promise<T | null>,
) {
  type Deployment = { id: number; sha: string; environment: string; production_environment?: boolean };
  type Status = { state: string; environment_url?: string; created_at: string; url?: string };
  const [records, publishedRelease] = await Promise.all([
    json<Deployment[]>(["api", `repos/${repo}/deployments?per_page=25`]),
    json(["release", "view", "--repo", repo, "--json", "tagName,url,publishedAt"]),
  ]);
  const deployments = await Promise.all((records ?? [])
    .filter((record) => record.production_environment === true || record.environment.toLowerCase() === "production")
    .slice(0, 5)
    .map(async ({ id, sha, environment }) => {
      const status = await json<Status[]>(["api", `repos/${repo}/deployments/${id}/statuses?per_page=1`]);
      const latest = status?.[0];
      return {
        id, commit: sha, environment,
        status: latest ? { state: latest.state, at: latest.created_at, url: latest.environment_url } : null,
      };
    }));
  return {
    productionDeployments: records === null ? null : deployments,
    publishedRelease,
  };
}
