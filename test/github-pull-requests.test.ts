import assert from "node:assert/strict";
import test from "node:test";
import { checkRuns, detail, parseAction, summarizeChecks, summary } from "../src/github-pull-requests.ts";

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
