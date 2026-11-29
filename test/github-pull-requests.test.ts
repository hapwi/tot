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

test("list queries keep GitHub state filters, pagination and provider author metadata", async () => {
  type ReaderStore = ConstructorParameters<typeof GitHubPullRequests>[0];
  const store = {
    get: (key: string) => key === "connection"
      ? { environmentId: "local", endpoint: "http://127.0.0.1:4318" }
      : key === "discovery"
        ? { environmentId: "local", projects: [{ id: "test", workspaceRoot: process.cwd() }] }
        : undefined,
  } as ReaderStore;
  const calls: string[][] = [];
  const avatarUrl = "https://avatars.githubusercontent.com/u/123";
  const connection = { pageInfo: { hasNextPage: true }, nodes: [{
    ...base,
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
