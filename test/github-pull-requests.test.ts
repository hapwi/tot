import assert from "node:assert/strict";
import test from "node:test";
import { checkRuns, detail, GitHubPullRequests, parseAction, summarizeChecks, summary } from "../src/github-pull-requests.ts";

const base = {
  number: 7,
  title: "Fix it",
  url: "https://github.com/o/r/pull/7",
  state: "OPEN",
  isDraft: false,
  author: { login: "pat", name: "Pat" },
  headRefName: "fix",
  baseRefName: "main",
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-02T00:00:00Z",
  additions: 3,
  deletions: 1,
  reviewDecision: "APPROVED",
  labels: [{ name: "bug", color: "d73a4a" }],
};

test("check runs keep the latest attempt and map GitHub states", () => {
  const runs = checkRuns([
    { __typename: "CheckRun", name: "test", workflowName: "CI", status: "COMPLETED", conclusion: "FAILURE" },
    { __typename: "CheckRun", name: "test", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS" },
    { __typename: "CheckRun", name: "lint", workflowName: "CI", status: "IN_PROGRESS", conclusion: "" },
    { __typename: "StatusContext", context: "deploy", state: "ERROR", targetUrl: "https://x" },
  ]);
  assert.deepEqual(
    runs.map((run) => [run.name, run.status]),
    [
      ["test", "success"],
      ["lint", "pending"],
      ["deploy", "failure"],
    ],
  );
  assert.deepEqual(summarizeChecks(runs), { total: 3, passed: 1, failed: 1, pending: 1 });
});

test("summaries distinguish draft, merged and closed pull requests", () => {
  assert.equal(summary(base).status, "open");
  assert.equal(summary({ ...base, isDraft: true }).status, "draft");
  assert.equal(summary({ ...base, state: "MERGED" }).status, "merged");
  assert.equal(summary({ ...base, state: "CLOSED" }).status, "closed");
  assert.equal(summary(base).review, "approved");
});

test("only usable provider avatar URLs are passed through", () => {
  const avatarUrl = "https://avatars.githubusercontent.com/u/123?v=4";
  assert.deepEqual(summary({ ...base, author: { login: "checks[bot]", __typename: "Bot", avatarUrl } }).author,
    { login: "checks[bot]", name: null, bot: true, avatarUrl });
  assert.equal(summary(base).author?.avatarUrl, null);
  assert.equal(summary({ ...base, author: { ...base.author, avatarUrl: "http://example.test/avatar" } }).author?.avatarUrl, null);
  assert.equal(summary({ ...base, author: null }).author, null);
});

type ReaderStore = ConstructorParameters<typeof GitHubPullRequests>[0];
const store = {
    get: (key: string) => key === "connection"
      ? { environmentId: "local", endpoint: "http://127.0.0.1:4318" }
      : key === "discovery"
        ? { environmentId: "local", projects: [{ id: "test", workspaceRoot: process.cwd() }] }
        : undefined,
  } as ReaderStore;

test("list queries keep GitHub state filters, pagination and provider author metadata", async () => {
  const calls: string[][] = [];
  const avatarUrl = "https://avatars.githubusercontent.com/u/123";
  const connection = { pageInfo: { hasNextPage: true }, nodes: [{
    ...base,
    repository: { nameWithOwner: "o/r" },
    author: { ...base.author, avatarUrl },
    labels: { nodes: base.labels },
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [
      { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
    ] } } } }] },
  }] };
  const reader = new GitHubPullRequests(store, async (args) => {
    calls.push(args);
    if (args[0] === "repo") return JSON.stringify({ nameWithOwner: "o/r" });
    if (args.some((arg) => arg.startsWith("q="))) return JSON.stringify({ data: { search: connection } });
    return JSON.stringify({ data: { repository: { nameWithOwner: "o/r", pullRequests: connection } } });
  });
  const filters = { open: ["OPEN"], merged: ["MERGED"], closed: ["CLOSED", "MERGED"], all: ["OPEN", "CLOSED", "MERGED"] };
  for (const [state, states] of Object.entries(filters)) {
    const list = await reader.list("test", { state, limit: 100 });
    const args = calls.at(-1)!;
    assert.deepEqual(args.slice(0, 4), ["api", "graphql", "-F", "limit=100"]);
    assert.deepEqual(args.filter((arg) => arg.startsWith("states[]=")), states.map((value) => `states[]=${value}`));
    assert.equal(list.repository, "o/r");
    assert.equal(list.hasMore, true);
    assert.equal(list.pullRequests[0]?.author?.avatarUrl, avatarUrl);
    assert.deepEqual(list.pullRequests[0]?.labels, base.labels);
    assert.deepEqual(list.pullRequests[0]?.checks, { total: 1, passed: 1, failed: 0, pending: 0 });
  }
  assert.equal(calls.length, 4);
  const list = await reader.list("test", { state: "merged", search: "notification" });
  assert.equal(list.pullRequests[0]?.author?.avatarUrl, avatarUrl);
  assert.ok(calls.at(-1)?.includes("q=( notification ) is:merged repo:o/r type:pr"));
});

test("the conversation orders comments, reviews and commits and skips empty review wrappers", () => {
  const pr = detail(
    {
      ...base,
      body: "Body",
      headRefOid: "a".repeat(40),
      mergeable: "CONFLICTING",
      comments: [{ id: "c1", author: { login: "sam" }, body: "Looks close", createdAt: "2026-11-01T03:00:00Z" }],
      reviews: [
        { id: "r1", author: { login: "kim" }, body: "", state: "COMMENTED", submittedAt: "2026-11-01T02:00:00Z" },
        { id: "r2", author: { login: "kim" }, body: "", state: "APPROVED", submittedAt: "2026-11-01T04:00:00Z" },
      ],
      commits: [{ oid: "b".repeat(40), messageHeadline: "Start", committedDate: "2026-11-01T01:00:00Z" }],
    },
    { nameWithOwner: "o/r", canWrite: true, mergeMethods: ["squash"] },
  );
  assert.deepEqual(
    pr.timeline.map((entry) => `${entry.kind}:${entry.id}`),
    [`commit:${"b".repeat(40)}`, "comment:c1", "review:r2"],
  );
  assert.equal(pr.mergeable, "conflicting");
  assert.equal(pr.headSha, "a".repeat(40));
});

test("actions are validated before anything reaches GitHub", () => {
  assert.throws(() => parseAction({ action: "comment", body: "  " }), /Write a comment/);
  assert.throws(() => parseAction({ action: "merge", method: "squash" }), /Reload/);
  assert.throws(() => parseAction({ action: "merge", method: "fast", headSha: "a".repeat(40) }), /merge method/);
  assert.throws(() => parseAction({ action: "delete" }), /Choose a pull request action/);
  assert.deepEqual(parseAction({ action: "merge", method: "rebase", headSha: "c".repeat(40) }), {
    action: "merge",
    method: "rebase",
    headSha: "c".repeat(40),
  });
});

test("simultaneous custom PR views share a read and actions bypass an older view", async () => {
  let reads = 0;
  let release!: () => void;
  let started!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const reading = new Promise<void>(resolve => { started = resolve; });
  const reader = new GitHubPullRequests(store, async args => {
    if (args[0] === "repo") return JSON.stringify({ nameWithOwner: "o/r", viewerPermission: "WRITE" });
    if (args[1] === "close") return "";
    const revision = ++reads;
    if (revision === 1) { started(); await barrier; }
    return JSON.stringify({ ...base, state: revision === 1 ? "OPEN" : "CLOSED" });
  });
  const prior = Promise.all([reader.detail("test", "7"), reader.detail("test", 7)]);
  await reading;
  const closed = await reader.act("test", 7, { action: "close" });
  release();
  assert.equal(closed.status, "closed");
  assert.equal(reads, 2);
  assert.deepEqual((await prior).map(row => row.status), ["open", "open"]);
});

test("concurrent equivalent lists share one read, and the next list sees host changes", async () => {
  let calls = 0;
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  const reader = new GitHubPullRequests(store, async () => {
    const revision = ++calls;
    await barrier;
    return JSON.stringify({ data: { repository: {
      nameWithOwner: "o/r",
      pullRequests: { pageInfo: { hasNextPage: false }, nodes: [{ ...base, title: `Revision ${revision}` }] },
    } } });
  });
  const [first, second] = await Promise.all([
    reader.list("test", { state: "open" }),
    reader.list("test", { state: "open", search: " ", limit: 30 }),
    new Promise<null>((resolve) => setTimeout(() => { release(); resolve(null); }, 25)),
  ]);
  assert.deepEqual([first, second].map((result) => result.pullRequests[0]?.title),
    ["Revision 1", "Revision 1"]);
  assert.equal((await reader.list("test", { state: "open" })).pullRequests[0]?.title, "Revision 2");
});

test("explicit merged search does not conflict with Open, and results stay in the project repository", async () => {
  const reader = new GitHubPullRequests(store, async (args) => {
    if (args[0] === "repo") return JSON.stringify({ nameWithOwner: "o/r" });
    assert.ok(args.includes("q=( is:merged ) repo:o/r type:pr"));
    return JSON.stringify({ data: { search: {
      pageInfo: { hasNextPage: false },
      nodes: [
        { ...base, state: "MERGED", repository: { nameWithOwner: "O/R" } },
        { ...base, number: 8, repository: { nameWithOwner: "other/r" } },
        { ...base, number: 9 },
      ],
    } } });
  });
  assert.deepEqual((await reader.list("test", { state: "open", search: "is:merged" })).pullRequests.map((row) => row.number), [7]);
});

test("a worker PR uses its exact published commit and reconciles an uncertain create without repeating it", async (t) => {
  const [{ execFileSync }, { mkdtempSync, rmSync }, { tmpdir }, { join }] = await Promise.all([
    import("node:child_process"), import("node:fs"), import("node:os"), import("node:path"),
  ]);
  const root = mkdtempSync(join(tmpdir(), "tot-pr-open-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git(["init", "-q", "-b", "fix"]);
  git(["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-qm", "checked", "--allow-empty"]);
  const headSha = git(["rev-parse", "HEAD"]);
  const localStore = {
    get: (key: string) => key === "discovery"
      ? { environmentId: "local", projects: [{ id: "test", workspaceRoot: root }] }
      : store.get(key),
  } as ReaderStore;
  let remote = "0".repeat(40);
  let opened = false;
  let creates = 0;
  const client = new GitHubPullRequests(localStore, async (args, cwd, body) => {
    assert.equal(cwd, root);
    if (args[0] === "repo") return JSON.stringify({ nameWithOwner: "o/r", viewerPermission: "WRITE" });
    if (args[0] === "api") return JSON.stringify({ object: { sha: remote } });
    if (args[1] === "list") return JSON.stringify(opened ? [
      { number: 7, url: "https://github.com/o/r/pull/7", headRefOid: headSha,
        headRefName: "fix", baseRefName: "main", isCrossRepository: false },
    ] : []);
    assert.equal(args[1], "create");
    assert.ok(args.includes("--draft"));
    assert.equal(body, "Checked at the fixture SHA");
    opened = true;
    creates++;
    throw new Error("Lost write receipt");
  });
  const input = { projectId: "test", repository: "o/r", worktreePath: null, title: "Fix",
    base: "main", body: "Checked at the fixture SHA", draft: true, headSha };
  await assert.rejects(client.openWorkerPullRequest(input, async () => {}), /published branch does not match/);
  assert.equal(creates, 0);
  remote = headSha;
  const result = await client.openWorkerPullRequest(input, async () => {});
  assert.equal(result.url, "https://github.com/o/r/pull/7");
  assert.equal(result.created, null, "the PR exists but the first create receipt was lost");
  const retry = await client.openWorkerPullRequest(input, async () => {});
  assert.equal(retry.created, false);
  assert.equal(creates, 1, "both attempts reconcile to one PR");
});

test("one combined PR requires the checked base and both worker commits after conflict resolution", async (t) => {
  const [{ execFileSync }, { mkdtempSync, rmSync, writeFileSync, readFileSync }, { tmpdir }, { join }] = await Promise.all([
    import("node:child_process"), import("node:fs"), import("node:os"), import("node:path"),
  ]);
  const directory = mkdtempSync(join(tmpdir(), "tot-pr-integration-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, "project");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  git(directory, "init", "-q", "-b", "main", root);
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "test@example.invalid");
  const edit = (cwd: string, value: string) => {
    writeFileSync(join(cwd, "shared"), value);
    git(cwd, "add", "shared");
    git(cwd, "commit", "-qm", "Checked " + value);
    return git(cwd, "rev-parse", "HEAD");
  };
  const base = edit(root, "base");
  const branch = (name: string) => {
    const cwd = join(directory, name);
    git(root, "worktree", "add", "-b", name, cwd, base);
    return cwd;
  };
  const left = edit(branch("left"), "first");
  const right = edit(branch("right"), "second");
  const checkout = branch("combined");
  writeFileSync(join(root, "shared"), "unrelated draft");
  const localStore = {
    get: (key: string) => key === "discovery"
      ? { environmentId: "local", projects: [{ id: "test", workspaceRoot: root }] }
      : store.get(key),
  } as ReaderStore;
  let published = left;
  let creates = 0;
  const client = new GitHubPullRequests(localStore, async args => {
    if (args[0] === "repo") return JSON.stringify({ nameWithOwner: "o/r", viewerPermission: "WRITE" });
    if (args[0] === "api") return JSON.stringify({ object: { sha: published } });
    if (args[1] === "list") return JSON.stringify(creates ? [{
      number: 8, url: "https://github.com/o/r/pull/8", headRefOid: published,
      headRefName: "combined", baseRefName: "main", isCrossRepository: false,
    }] : []);
    assert.equal(args[1], "create");
    assert.equal(args[args.indexOf("--head") + 1], "combined");
    creates++;
    return "https://github.com/o/r/pull/8";
  });
  const open = () => client.openWorkerPullRequest({
    projectId: "test", repository: "o/r", worktreePath: checkout, title: "Combined update",
    base: "main", body: "Checked both changes", headSha: published,
    integrationCommits: [base, left, right], assignedBranch: "combined",
  }, async () => {});
  git(checkout, "merge", "--ff-only", left);
  await assert.rejects(open(), /Merge the exact inputs/);
  assert.throws(() => git(checkout, "merge", "--no-edit", right));
  assert.match(git(checkout, "status", "--porcelain"), /UU shared/);
  await assert.rejects(open(), /Resolve remaining conflicts/);
  assert.equal(creates, 0);
  published = edit(checkout, "first and second");
  const refresh = branch("refresh");
  const updatedBase = edit(refresh, "late base change");
  assert.throws(() => git(checkout, "merge", "--no-edit", updatedBase));
  git(checkout, "restore", "--source=HEAD", "--staged", "--worktree", "shared");
  assert.equal(git(checkout, "status", "--porcelain"), "");
  await assert.rejects(open(), /Resolve remaining conflicts/);
  assert.equal(creates, 0);
  published = edit(checkout, "first and second with late base change");
  const result = await open();
  assert.equal(result.url, "https://github.com/o/r/pull/8");
  assert.equal((await open()).created, false);
  assert.equal(creates, 1);
  assert.equal(git(root, "rev-parse", "HEAD"), base);
  assert.equal(readFileSync(join(root, "shared"), "utf8"), "unrelated draft");
  assert.equal(git(root, "rev-parse", "left"), left);
  assert.equal(git(root, "rev-parse", "right"), right);
});
