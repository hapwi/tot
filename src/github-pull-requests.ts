import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { isRecord } from "./shared/json.ts";
import { authorizedProject } from "./workbench.ts";
import type { Store } from "./store.ts";

/**
 * Tot's own pull request reader, run against a project's checkout with the host's GitHub CLI
 * sign-in. It never goes through the bundled T3 backend.
 */

export type PullRequestFilter = "open" | "merged" | "closed" | "all";
export type PullRequestStatus = "open" | "draft" | "merged" | "closed";
export type CheckStatus = "success" | "failure" | "pending" | "skipped" | "neutral";
export type ReviewDecision = "approved" | "changes-requested" | "review-required" | null;
export type MergeMethod = "squash" | "merge" | "rebase";

export type Person = { login: string; name: string | null; bot: boolean; avatarUrl: string | null };
export type Check = {
  name: string;
  workflow: string | null;
  status: CheckStatus;
  url: string | null;
  description: string | null;
};
export type ChecksSummary = { total: number; passed: number; failed: number; pending: number };

export type PullRequestSummary = {
  number: number;
  title: string;
  url: string;
  status: PullRequestStatus;
  author: Person | null;
  headBranch: string;
  baseBranch: string;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  additions: number;
  deletions: number;
  review: ReviewDecision;
  checks: ChecksSummary;
  labels: { name: string; color: string | null }[];
};

export type TimelineEntry =
  | { kind: "comment"; id: string; author: Person | null; body: string; at: string; url: string | null }
  | {
      kind: "review";
      id: string;
      author: Person | null;
      body: string;
      at: string;
      state: "approved" | "changes-requested" | "commented" | "dismissed";
    }
  | { kind: "commit"; id: string; author: string | null; headline: string; at: string };

export type PullRequestDetail = PullRequestSummary & {
  repository: string;
  body: string;
  headSha: string;
  changedFiles: number;
  files: { path: string; additions: number; deletions: number }[];
  checkRuns: Check[];
  commits: { sha: string; headline: string; author: string | null; at: string }[];
  timeline: TimelineEntry[];
  reviewers: { login: string; state: string | null }[];
  mergeable: "mergeable" | "conflicting" | "unknown";
  mergeState: string | null;
  canWrite: boolean;
  mergeMethods: MergeMethod[];
};

export type PullRequestList = {
  repository: string;
  pullRequests: PullRequestSummary[];
  hasMore: boolean;
};

export type PullRequestAction =
  | { action: "comment"; body: string }
  | { action: "approve"; body?: string }
  | { action: "request-changes"; body: string }
  | { action: "merge"; method: MergeMethod; headSha: string }
  | { action: "ready" | "draft" | "close" | "reopen" };

type Run = (args: string[], cwd: string, input?: string) => Promise<string>;

class GitHubError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

const runGh: Run = (args, cwd, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      "gh",
      args,
      {
        cwd,
        timeout: 45_000,
        maxBuffer: 24 * 1024 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1", GH_NO_UPDATE_NOTIFIER: "1" },
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT")
          return reject(
            new GitHubError(
              "GitHub CLI isn’t installed on the Tot host. Install gh and run gh auth login.",
              503,
            ),
          );
        const detail = String(stderr || error.message).trim().split("\n").slice(-3).join(" ");
        if (/auth login|not logged|authentication/i.test(detail))
          return reject(
            new GitHubError("Sign in to GitHub on the Tot host with gh auth login.", 503),
          );
        reject(new GitHubError(detail || "GitHub didn’t answer.", 502));
      },
    );
    if (input !== undefined) child.stdin?.end(input);
  });

const text = (value: unknown) => (typeof value === "string" ? value : "");
const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
function avatarUrl(value: unknown) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  return url?.protocol === "https:" && !url.username && !url.password ? url.href : null;
}
const person = (value: unknown): Person | null =>
  isRecord(value) && typeof value.login === "string" && value.login
    ? {
        login: value.login,
        name: typeof value.name === "string" && value.name ? value.name : null,
        bot: value.__typename === "Bot" || value.is_bot === true || value.login.endsWith("[bot]"),
        avatarUrl: avatarUrl(value.avatarUrl),
      }
    : null;

function status(value: Record<string, unknown>): PullRequestStatus {
  const state = text(value.state).toUpperCase();
  if (state === "MERGED") return "merged";
  if (state === "CLOSED") return "closed";
  return value.isDraft === true ? "draft" : "open";
}

function review(value: unknown): ReviewDecision {
  if (value === "APPROVED") return "approved";
  if (value === "CHANGES_REQUESTED") return "changes-requested";
  if (value === "REVIEW_REQUIRED") return "review-required";
  return null;
}

export function checkRuns(value: unknown): Check[] {
  if (!Array.isArray(value)) return [];
  const runs = value.filter(isRecord).map((entry): Check => {
    if (entry.__typename === "StatusContext") {
      const state = text(entry.state).toUpperCase();
      return {
        name: text(entry.context) || "Status",
        workflow: null,
        status:
          state === "SUCCESS"
            ? "success"
            : state === "FAILURE" || state === "ERROR"
              ? "failure"
              : "pending",
        url: text(entry.targetUrl) || null,
        description: text(entry.description) || null,
      };
    }
    const conclusion = text(entry.conclusion).toUpperCase();
    const done = text(entry.status).toUpperCase() === "COMPLETED";
    return {
      name: text(entry.name) || "Check",
      workflow: text(entry.workflowName) || null,
      status: !done
        ? "pending"
        : conclusion === "SUCCESS"
          ? "success"
          : conclusion === "SKIPPED"
            ? "skipped"
            : conclusion === "NEUTRAL"
              ? "neutral"
              : "failure",
      url: text(entry.detailsUrl) || null,
      description: null,
    };
  });
  // Re-runs report every attempt; keep the latest result for each check name.
  return [...new Map(runs.map((run) => [`${run.workflow ?? ""}/${run.name}`, run])).values()];
}

export function summarizeChecks(runs: Check[]): ChecksSummary {
  return {
    total: runs.length,
    passed: runs.filter((run) => ["success", "skipped", "neutral"].includes(run.status)).length,
    failed: runs.filter((run) => run.status === "failure").length,
    pending: runs.filter((run) => run.status === "pending").length,
  };
}

const LIST_FIELDS =
  "number,title,url,state,isDraft,author,headRefName,baseRefName,createdAt,updatedAt,mergedAt,closedAt,additions,deletions,reviewDecision,statusCheckRollup,labels";
const DETAIL_FIELDS = `${LIST_FIELDS},body,headRefOid,changedFiles,files,commits,comments,reviews,latestReviews,reviewRequests,mergeable,mergeStateStatus`;

const listFragment = `fragment Row on PullRequest {
  number title url state isDraft headRefName baseRefName createdAt updatedAt mergedAt closedAt
  additions deletions reviewDecision
  author { __typename login avatarUrl(size: 64) ... on User { name } }
  labels(first: 100) { nodes { name color } }
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
    __typename
    ... on StatusContext { context state }
    ... on CheckRun { name status conclusion checkSuite { workflowRun { workflow { name } } } }
  } } } } } }
}`;
const listQuery = `query($owner: String!, $repo: String!, $limit: Int!, $states: [PullRequestState!]!) {
  repository(owner: $owner, name: $repo) {
    nameWithOwner
    pullRequests(first: $limit, states: $states, orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { ...Row }
      pageInfo { hasNextPage }
    }
  }
} ${listFragment}`;
const searchQuery = `query($q: String!, $limit: Int!) {
  search(query: $q, type: ISSUE_ADVANCED, first: $limit) {
    nodes { ...Row ... on PullRequest { repository { nameWithOwner } } }
    pageInfo { hasNextPage }
  }
} ${listFragment}`;
const statesByFilter: Record<PullRequestFilter, string[]> = {
  open: ["OPEN"],
  merged: ["MERGED"],
  closed: ["CLOSED", "MERGED"],
  all: ["OPEN", "CLOSED", "MERGED"],
};

const object = (value: unknown) => (isRecord(value) ? value : {});
function nodes(value: unknown) {
  const rows = object(value).nodes;
  return Array.isArray(rows) ? rows.filter(isRecord) : [];
}

function listSummary(row: Record<string, unknown>) {
  const commit = object(nodes(row.commits)[0]?.commit);
  const checks = nodes(object(commit.statusCheckRollup).contexts).map((run) => ({
    ...run,
    workflowName: object(object(object(run.checkSuite).workflowRun).workflow).name,
  }));
  return summary({ ...row, labels: nodes(row.labels), statusCheckRollup: checks });
}

function listResult(repository: string, connection: unknown, search = false): PullRequestList {
  const { nodes: rows, pageInfo } = object(connection);
  const hasMore = object(pageInfo).hasNextPage;
  if (!Array.isArray(rows) || typeof hasMore !== "boolean")
    throw new GitHubError("GitHub returned an unreadable list.");
  return {
    repository,
    pullRequests: rows.filter(isRecord).filter((row) =>
      !search || text(object(row.repository).nameWithOwner).toLowerCase() === repository.toLowerCase()
    ).map(listSummary),
    hasMore,
  };
}

function searchTerms(search: string, repository: string, state: PullRequestFilter) {
  const stateSpecified = /(?:^|\s)(?:state:(?:open|closed)|is:(?:open|closed|merged))(?=\s|$)/i.test(search);
  const qualifier = !stateSpecified && (state === "open" || state === "closed") ? `state:${state}` : "";
  return [`( ${search} )`, state === "merged" ? "is:merged" : "", `repo:${repository}`, qualifier, "type:pr"]
    .filter(Boolean)
    .join(" ");
}

function repositoryError(error: unknown): never {
  if (
    error instanceof GitHubError &&
    /no git remotes|not a git repository|none of the git remotes/i.test(error.message)
  )
    throw new GitHubError("This project has no GitHub remote.", 404);
  throw error;
}

export function summary(value: unknown): PullRequestSummary {
  if (!isRecord(value) || typeof value.number !== "number")
    throw new GitHubError("GitHub returned an unreadable pull request.");
  return {
    number: value.number,
    title: text(value.title),
    url: text(value.url),
    status: status(value),
    author: person(value.author),
    headBranch: text(value.headRefName),
    baseBranch: text(value.baseRefName),
    createdAt: text(value.createdAt),
    updatedAt: text(value.updatedAt),
    mergedAt: text(value.mergedAt) || null,
    closedAt: text(value.closedAt) || null,
    additions: count(value.additions),
    deletions: count(value.deletions),
    review: review(value.reviewDecision),
    checks: summarizeChecks(checkRuns(value.statusCheckRollup)),
    labels: Array.isArray(value.labels)
      ? value.labels
          .filter(isRecord)
          .map((label) => ({ name: text(label.name), color: text(label.color) || null }))
          .filter((label) => label.name)
      : [],
  };
}

const reviewState = (value: unknown) =>
  value === "APPROVED"
    ? ("approved" as const)
    : value === "CHANGES_REQUESTED"
      ? ("changes-requested" as const)
      : value === "DISMISSED"
        ? ("dismissed" as const)
        : ("commented" as const);

export function detail(
  value: unknown,
  repository: { nameWithOwner: string; canWrite: boolean; mergeMethods: MergeMethod[] },
): PullRequestDetail {
  if (!isRecord(value)) throw new GitHubError("GitHub returned an unreadable pull request.");
  const runs = checkRuns(value.statusCheckRollup);
  const commits = (Array.isArray(value.commits) ? value.commits : [])
    .filter(isRecord)
    .map((commit) => ({
      sha: text(commit.oid),
      headline: text(commit.messageHeadline),
      author: Array.isArray(commit.authors)
        ? (commit.authors.filter(isRecord).map((a) => text(a.login) || text(a.name))[0] ?? null)
        : null,
      at: text(commit.committedDate) || text(commit.authoredDate),
    }))
    .filter((commit) => commit.sha);
  const comments: TimelineEntry[] = (Array.isArray(value.comments) ? value.comments : [])
    .filter(isRecord)
    .map((comment) => ({
      kind: "comment" as const,
      id: text(comment.id) || text(comment.url),
      author: person(comment.author),
      body: text(comment.body),
      at: text(comment.createdAt),
      url: text(comment.url) || null,
    }));
  const reviews: TimelineEntry[] = (Array.isArray(value.reviews) ? value.reviews : [])
    .filter(isRecord)
    // An empty "commented" review is only the wrapper around inline comments.
    .filter((entry) => text(entry.body).trim() || reviewState(entry.state) !== "commented")
    .map((entry) => ({
      kind: "review" as const,
      id: text(entry.id) || `${text(entry.submittedAt)}:${text((entry.author as { login?: string })?.login)}`,
      author: person(entry.author),
      body: text(entry.body),
      at: text(entry.submittedAt),
      state: reviewState(entry.state),
    }));
  const timeline = [
    ...comments,
    ...reviews,
    ...commits.map((commit) => ({
      kind: "commit" as const,
      id: commit.sha,
      author: commit.author,
      headline: commit.headline,
      at: commit.at,
    })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const latest = new Map<string, string | null>();
  for (const request of Array.isArray(value.reviewRequests) ? value.reviewRequests : [])
    if (isRecord(request)) {
      const login = text(request.login) || text(request.name) || text(request.slug);
      if (login) latest.set(login, null);
    }
  for (const entry of Array.isArray(value.latestReviews) ? value.latestReviews : [])
    if (isRecord(entry) && person(entry.author))
      latest.set(person(entry.author)!.login, reviewState(entry.state));
  const mergeable = text(value.mergeable).toUpperCase();
  return {
    ...summary(value),
    repository: repository.nameWithOwner,
    body: text(value.body),
    headSha: text(value.headRefOid),
    changedFiles: count(value.changedFiles),
    files: (Array.isArray(value.files) ? value.files : [])
      .filter(isRecord)
      .map((file) => ({
        path: text(file.path),
        additions: count(file.additions),
        deletions: count(file.deletions),
      }))
      .filter((file) => file.path),
    checkRuns: runs,
    commits,
    timeline,
    reviewers: [...latest].map(([login, state]) => ({ login, state })),
    mergeable:
      mergeable === "MERGEABLE" ? "mergeable" : mergeable === "CONFLICTING" ? "conflicting" : "unknown",
    mergeState: text(value.mergeStateStatus) || null,
    canWrite: repository.canWrite,
    mergeMethods: repository.mergeMethods,
  };
}

const number = (value: unknown) => {
  const parsed = typeof value === "string" ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isSafeInteger(parsed) || parsed < 1)
    throw new GitHubError("Choose a pull request number.", 400);
  return parsed;
};

export class GitHubPullRequests {
  private repositories = new Map<
    string,
    { at: number; value: Promise<{ nameWithOwner: string; canWrite: boolean; mergeMethods: MergeMethod[] }> }
  >();
  private readonly detailReads = new Map<string, Promise<PullRequestDetail>>();
  private listReads = new Map<string, Map<string, Promise<PullRequestList>>>();
  private store: Pick<Store, "get">;
  private run: Run;

  constructor(store: Pick<Store, "get">, run: Run = runGh) {
    this.store = store;
    this.run = run;
  }

  private async checkout(projectId: string | null) {
    const project = authorizedProject(this.store, projectId);
    try {
      return await realpath(project.workspaceRoot);
    } catch {
      throw new GitHubError("This project is not available on the Tot host.", 404);
    }
  }

  private repository(root: string) {
    const cached = this.repositories.get(root);
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.value;
    const value = this.run(
      [
        "repo",
        "view",
        "--json",
        "nameWithOwner,viewerPermission,mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed",
      ],
      root,
    )
      .then((output) => {
        const repo = JSON.parse(output);
        if (!isRecord(repo) || typeof repo.nameWithOwner !== "string")
          throw new GitHubError("This project has no GitHub repository.", 404);
        const methods: MergeMethod[] = [];
        if (repo.squashMergeAllowed !== false) methods.push("squash");
        if (repo.mergeCommitAllowed !== false) methods.push("merge");
        if (repo.rebaseMergeAllowed !== false) methods.push("rebase");
        return {
          nameWithOwner: repo.nameWithOwner,
          canWrite: ["ADMIN", "MAINTAIN", "WRITE"].includes(text(repo.viewerPermission)),
          mergeMethods: methods,
        };
      })
      .catch((error: unknown) => {
        this.repositories.delete(root);
        repositoryError(error);
      });
    this.repositories.set(root, { at: Date.now(), value });
    return value;
  }

  async list(
    projectId: string | null,
    options: { state?: string | null; search?: string | null; limit?: number },
  ): Promise<PullRequestList> {
    const root = await this.checkout(projectId);
    const state = (["open", "merged", "closed", "all"] as const).find((s) => s === options.state) ?? "open";
    const requestedLimit = options.limit ?? 30;
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(Math.max(Math.trunc(requestedLimit), 1), 100)
      : 30;
    const search = (options.search ?? "").trim().slice(0, 200);
    const key = JSON.stringify([state, search, limit]);
    let reads = this.listReads.get(root);
    if (!reads) {
      reads = new Map();
      this.listReads.set(root, reads);
    }
    const pending = reads.get(key);
    if (pending) return pending;
    const read = this.readList(root, state, search, limit).finally(() => {
      reads.delete(key);
      if (reads.size === 0 && this.listReads.get(root) === reads) this.listReads.delete(root);
    });
    reads.set(key, read);
    return read;
  }

  private async readList(root: string, state: PullRequestFilter, search: string, limit: number) {
    const args = ["api", "graphql", "-F", `limit=${limit}`];
    if (search) {
      const { nameWithOwner } = await this.repository(root);
      const output = await this.run(
        [...args, "-f", `query=${searchQuery}`, "-f", `q=${searchTerms(search, nameWithOwner, state)}`],
        root,
      );
      return listResult(nameWithOwner, object(object(JSON.parse(output)).data).search, true);
    }
    const output = await this.run(
      [
        ...args,
        "-f", `query=${listQuery}`,
        "-F", "owner={owner}",
        "-F", "repo={repo}",
        ...statesByFilter[state].flatMap((value) => ["-f", `states[]=${value}`]),
      ],
      root,
    ).catch(repositoryError);
    const repo = object(object(object(JSON.parse(output)).data).repository);
    if (typeof repo.nameWithOwner !== "string")
      throw new GitHubError("This project has no GitHub repository.", 404);
    return listResult(repo.nameWithOwner, repo.pullRequests);
  }

  async openWorkerPullRequest(input: {
    projectId: string;
    repository: string;
    worktreePath: string | null;
    title: string;
    body: string;
    headSha: string;
    base?: string;
    draft?: boolean;
    integrationCommits?: readonly string[];
    assignedBranch?: string | null;
  }, guard: () => Promise<void>) {
    const git = promisify(execFile);
    const checkBranch = (branch: string) => {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,180}$/u.test(branch) ||
          branch.includes("..") || branch.endsWith("/") || branch.endsWith(".lock"))
        throw new GitHubError("Choose an exact local or base branch name.", 400);
      return branch;
    };
    const root = await this.checkout(input.projectId);
    const checkout = input.worktreePath ? await realpath(input.worktreePath) : root;
    if (checkout !== root) {
      const { stdout } = await git("git", ["worktree", "list", "--porcelain", "-z"], { cwd: root, timeout: 4000 });
      const paths = await Promise.all(stdout.split("\0").filter((row) => row.startsWith("worktree "))
        .map((row) => realpath(row.slice(9)).catch(() => null)));
      if (!paths.includes(checkout)) throw new GitHubError("The worker checkout no longer belongs to this project.", 403);
    }
    const origin = await this.repository(root);
    if (!origin.canWrite || origin.nameWithOwner.toLowerCase() !== input.repository.toLowerCase())
      throw new GitHubError("The authenticated GitHub repository does not match this project's write scope.", 403);
    const repo = origin.nameWithOwner;
    const branch = checkBranch((await git("git", ["branch", "--show-current"], { cwd: checkout, timeout: 4000 })).stdout.trim());
    const verifyHead = async () => {
      const current = await git("git", ["rev-parse", "HEAD"], { cwd: checkout, timeout: 4000 });
      const checked = await git("git", ["branch", "--show-current"], { cwd: checkout, timeout: 4000 });
      if (current.stdout.trim() !== input.headSha || checked.stdout.trim() !== branch)
        throw new GitHubError("The worker branch moved. Check its new head before retrying.", 409);
      if (input.integrationCommits) {
        if (checkout === root || input.assignedBranch !== branch)
          throw new GitHubError("Return to the assigned integration worktree and branch before opening the PR.", 409);
        const options = { cwd: checkout, timeout: 4000 };
        // A staged "keep ours" resolution can have a clean index while a merge
        // is still in progress. The checked head must be the completed merge.
        const merging = await git("git", ["rev-parse", "--quiet", "--verify", "MERGE_HEAD"], options)
          .then(() => true, error => { if (error.code !== 1) throw error; return false; });
        if (merging || (await git("git", ["status", "--porcelain"], options)).stdout.trim())
          throw new GitHubError("Resolve remaining conflicts and commit the checked integration before opening the PR.", 409);
        for (const commit of input.integrationCommits) {
          try {
            await git("git", ["--no-replace-objects", "merge-base", "--is-ancestor", commit, input.headSha], options);
          } catch {
            throw new GitHubError(`Cannot verify ${commit} in this integration. Merge the exact inputs, resolve conflicts, and recheck the combined branch.`, 409);
          }
        }
      }
    };
    await verifyHead();
    const base = checkBranch(input.base ?? text(object(object(JSON.parse(await this.run(
      ["repo", "view", `github.com/${repo}`, "--json", "defaultBranchRef"], root,
    ))).defaultBranchRef).name));
    const find = async () => {
      const rows: unknown = JSON.parse(await this.run(
        ["pr", "list", "--repo", `github.com/${repo}`, "--state", "open", "--head", branch, "--base", base,
          "--limit", "10", "--json", "number,url,headRefOid,headRefName,baseRefName,isCrossRepository,isDraft"], root,
      ));
      const matches = Array.isArray(rows) ? rows.filter(isRecord).filter((row) =>
        row.isCrossRepository === false && row.headRefName === branch && row.baseRefName === base) : [];
      if (matches.length > 1) throw new GitHubError("More than one PR matched this branch and base.", 409);
      const found = matches[0];
      if (!found) return null;
      const id = number(found.number);
      const url = `https://github.com/${repo}/pull/${id}`;
      if (typeof found.url !== "string" || found.url.toLowerCase() !== url.toLowerCase())
        throw new GitHubError("The forge returned a pull request outside the project.", 409);
      return { number: id, url, headSha: typeof found.headRefOid === "string" ? found.headRefOid : null };
    };
    await guard();
    const existing = await find();
    await guard();
    if (existing) {
      if (existing.headSha !== input.headSha)
        throw new GitHubError("An existing PR points at a different commit. Read it before taking action.", 409);
      await verifyHead();
      return { ...existing, created: false, branch, base };
    }
    const ref = branch.split("/").map(encodeURIComponent).join("/");
    const remote = object(JSON.parse(await this.run(["api", "--hostname", "github.com", `repos/${repo}/git/ref/heads/${ref}`], root)));
    if (object(remote.object).sha !== input.headSha)
      throw new GitHubError("The published branch does not match the checked commit. Use your normal approved Git push first.", 409);
    await verifyHead();
    await guard();
    let opened = false;
    try {
      await this.run(["pr", "create", "--repo", `github.com/${repo}`, "--head", branch, "--base", base, "--title", input.title,
        "--body-file", "-", ...(input.draft ? ["--draft"] : [])], root, input.body);
      opened = true;
    } catch {
      // Reconcile the exact branch once. A timeout may mean the forge already created the PR.
    }
    const actual = await find().catch(() => null);
    if (!actual)
      throw new GitHubError("PR creation was not confirmed. Read the exact branch on GitHub before trying again.", 409);
    this.listReads.delete(root);
    return { ...actual, created: opened ? true : null, branch, base,
      ...(actual.headSha !== input.headSha ? { warning: "The head moved. Review the PR before using it." } : {}) };
  }

  async detail(projectId: string | null, value: unknown): Promise<PullRequestDetail> {
    const root = await this.checkout(projectId);
    const repo = await this.repository(root);
    const target = number(value);
    const key = JSON.stringify([root, repo.nameWithOwner, target]);
    const pending = this.detailReads.get(key);
    if (pending) return pending;
    const read = this.run(
      ["pr", "view", String(target), "--repo", repo.nameWithOwner, "--json", DETAIL_FIELDS],
      root,
    ).then(output => detail(JSON.parse(output), repo)).finally(() => {
      if (this.detailReads.get(key) === read) this.detailReads.delete(key);
    });
    this.detailReads.set(key, read);
    return read;
  }

  async diff(projectId: string | null, value: unknown, expectedRepository?: string) {
    const root = await this.checkout(projectId);
    const repo = await this.repository(root);
    if (expectedRepository !== undefined && expectedRepository.toLowerCase() !== repo.nameWithOwner.toLowerCase())
      throw new GitHubError("The GitHub checkout no longer matches the registered PR repository.", 409);
    const patch = await this.run(
      ["pr", "diff", String(number(value)), "--repo", repo.nameWithOwner, "--color", "never"],
      root,
    ).catch((error: unknown) => {
      if (error instanceof GitHubError && /too large|exceeded|maximum/i.test(error.message))
        throw new GitHubError("This diff is too large for GitHub to send. Open it on GitHub.", 413);
      throw error;
    });
    return { patch };
  }

  async act(projectId: string | null, value: unknown, input: unknown) {
    const root = await this.checkout(projectId);
    const repo = await this.repository(root);
    if (!repo.canWrite)
      throw new GitHubError("Your GitHub account can’t change pull requests in this repository.", 403);
    const target = String(number(value));
    const action = parseAction(input);
    const base = ["--repo", repo.nameWithOwner];
    switch (action.action) {
      case "comment":
        await this.run(["pr", "comment", target, ...base, "--body-file", "-"], root, action.body);
        break;
      case "approve":
        await this.run(
          ["pr", "review", target, ...base, "--approve", "--body-file", "-"],
          root,
          action.body ?? "",
        );
        break;
      case "request-changes":
        await this.run(
          ["pr", "review", target, ...base, "--request-changes", "--body-file", "-"],
          root,
          action.body,
        );
        break;
      case "merge":
        if (!repo.mergeMethods.includes(action.method))
          throw new GitHubError("This repository doesn’t allow that merge method.", 400);
        // Merge exactly the commit that was on screen; a newer push needs another look.
        await this.run(
          ["pr", "merge", target, ...base, `--${action.method}`, "--match-head-commit", action.headSha],
          root,
        );
        break;
      case "ready":
        await this.run(["pr", "ready", target, ...base], root);
        break;
      case "draft":
        await this.run(["pr", "ready", target, ...base, "--undo"], root);
        break;
      case "close":
        await this.run(["pr", "close", target, ...base], root);
        break;
      case "reopen":
        await this.run(["pr", "reopen", target, ...base], root);
        break;
    }
    this.listReads.delete(root);
    // The action must never reuse a view that started before the mutation.
    this.detailReads.delete(JSON.stringify([root, repo.nameWithOwner, Number(target)]));
    return this.detail(projectId, target);
  }
}

export function parseAction(input: unknown): PullRequestAction {
  if (!isRecord(input)) throw new GitHubError("Choose a pull request action.", 400);
  const body = typeof input.body === "string" ? input.body : "";
  if (body.length > 65_536) throw new GitHubError("That comment is too long.", 400);
  switch (input.action) {
    case "comment":
    case "request-changes":
      if (!body.trim()) throw new GitHubError("Write a comment first.", 400);
      return { action: input.action, body };
    case "approve":
      return { action: "approve", body };
    case "merge":
      if (!["squash", "merge", "rebase"].includes(String(input.method)))
        throw new GitHubError("Choose a merge method.", 400);
      if (typeof input.headSha !== "string" || !/^[a-f0-9]{40}$/.test(input.headSha))
        throw new GitHubError("Reload the pull request before merging.", 400);
      return { action: "merge", method: input.method as MergeMethod, headSha: input.headSha };
    case "ready":
    case "draft":
    case "close":
    case "reopen":
      return { action: input.action };
    default:
      throw new GitHubError("Choose a pull request action.", 400);
  }
}
