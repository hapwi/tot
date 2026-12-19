import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rememberNativePullRequests } from "../src/chat/result-cards.ts";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import type { WorkRow } from "../src/shared/records.ts";
import {
  forgetPullRequestCheck,
  syncPullRequests,
  githubSnapshot,
  pullRequestIdentity,
} from "../src/pull-requests.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-pr-")),
    store = new Store(directory),
    t3 = new T3(store);
  store.set("connection", { environmentId: "regular" });
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { store, t3 };
}
function work(id: string, thread_id: string): WorkRow {
  return {
    id,
    thread_id,
    project_id: "project",
    coordinator_id: "tot",
    request: "Ship",
    prompt: "",
    status: "completed",
    run_id: "run",
    message_id: null,
    credential_id: null,
    result: null,
    error: null,
    activity: "[]",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
  };
}

test("PR references dedupe by host/repository/number, persist ownership and refresh actual host state", async (t) => {
  const { store, t3 } = fixture(t);
  const pr = {
    host: "github.com",
    repository: "owner/repo",
    number: 12,
    url: "https://github.com/owner/repo/pull/12",
    state: "open",
    isDraft: true,
    title: "Feature",
  };
  t.mock.method(t3, "call", async () => ({ pullRequests: [pr, pr] }));
  const request = work("request-a", "thread-a");
  let state = "OPEN";
  const options = {
    readGithub: async () => ({
      url: pr.url,
      state,
      title: "Feature",
      headRefName: "feature",
      baseRefName: "main",
      statusCheckRollup: [{ conclusion: "SUCCESS" }, { status: "IN_PROGRESS" }],
      reviewDecision: "REVIEW_REQUIRED",
    }),
  };
  await syncPullRequests(store, t3, request, options);
  assert.equal(store.get("pull-request-cards", []).length, 1);
  assert.deepEqual(store.get("pull-request-cards", [])[0].checks, {
    total: 2,
    passed: 1,
    failed: 0,
    pending: 1,
  });
  forgetPullRequestCheck(store, "request-a");
  state = "MERGED";
  await syncPullRequests(store, t3, request, options);
  assert.equal(store.get("pull-request-cards", [])[0].state, "merged");
  assert.equal(store.get("pull-request-cards", [])[0].workId, "request-a");
  assert.equal(store.get("pull-request-cards", [])[0].source, "github_live");
});

test("other forges keep their own host and cached state without borrowing GitHub status", async (t) => {
  const { store, t3 } = fixture(t);
  const pr = {
    host: "origin.example",
    repository: "pete/bbp",
    number: 30,
    url: "https://origin.example/pete/bbp/pulls/30",
    state: "merged",
  };
  t.mock.method(t3, "call", async () => ({ pullRequests: [pr] }));
  await syncPullRequests(store, t3, work("bbp-request", "bbp-thread"), {
    readGithub: () => {
      throw new Error("Must not use GitHub");
    },
  });
  assert.equal(store.get("pull-request-cards", [])[0].source, "t3_snapshot");
  assert.equal(store.get("pull-request-cards", [])[0].checks, null);
  assert.throws(() => pullRequestIdentity({ ...pr, url: "https://github.com/pete/bbp/pull/30" }));
  assert.equal(githubSnapshot({}).checks, null);
});

test("a task whose source is Tot Chat reads the shared thread but owns only its explicitly linked pull requests", async (t) => {
  const { store, t3 } = fixture(t);
  const prs = [31, 32, 33].map((number) => ({
    host: "github.com",
    repository: "owner/repo",
    number,
    url: `https://github.com/owner/repo/pull/${number}`,
    state: "open",
    title: `PR ${number}`,
  }));
  const calls: string[] = [];
  t.mock.method(t3, "call", async (_name: string, input: { threadId: string }) => {
    calls.push(input.threadId);
    return { pullRequests: [] };
  });
  for (const id of ["first", "second"])
    store.set(`work-source:${id}`, {
      backend: "tot-t3",
      threadId: "tot-thread",
      environmentId: "tot-env",
    } as never);
  store.set("task-pr-links", [
    { prId: "github.com/owner/repo#31", taskId: "first", url: prs[0].url, linkedAt: "2026-10-20" },
    { prId: "github.com/owner/repo#32", taskId: "first", url: prs[1].url, linkedAt: "2026-10-20" },
    { prId: "github.com/owner/repo#32", taskId: "second", url: prs[1].url, linkedAt: "2026-10-20" },
  ]);
  const options = {
    readTotThread: async () => prs as never,
    readGithub: async (pr: { url: string }) => ({
      url: pr.url,
      state: "OPEN",
      title: "x",
      headRefName: "fix",
      baseRefName: "main",
      statusCheckRollup: [{ status: "IN_PROGRESS" }],
      reviewDecision: "APPROVED",
    }),
  };
  await syncPullRequests(store, t3, work("first", "tot-thread"), options);
  await syncPullRequests(store, t3, work("second", "tot-thread"), options);
  assert.deepEqual(calls, [], "the worker client is never asked about Tot's own thread");
  const cards = store.get("pull-request-cards", []);
  assert.deepEqual(
    cards.map((card) => [card.number, card.workId]),
    [
      [31, "first"],
      [32, "first"],
    ],
    "two pull requests for one task",
  );
  assert.deepEqual(
    cards
      .find((card) => card.number === 32)!
      .associations?.map((link) => link.workId)
      .sort(),
    ["first", "second"],
    "one pull request for two tasks, because both were linked explicitly",
  );
  assert.deepEqual(
    store.get("unassigned-pull-requests", []).map((pr) => pr.number),
    [33],
    "an unlinked pull request stays unassigned",
  );
});

test("task review can distinguish observed branch and merge commits without inventing them", () => {
  const head = "a".repeat(40),
    merge = "b".repeat(40);
  const record = githubSnapshot({ state: "MERGED", headRefOid: head, mergeCommit: { oid: merge } });
  assert.equal(record.headCommit, head);
  assert.equal(record.mergeCommit, merge);
  assert.equal(githubSnapshot({ mergeCommit: { oid: "not-a-commit" } }).mergeCommit, null);
});

test("native conflict snapshots survive unavailable GitHub reads and unknown recomputation", async (t) => {
  const { store, t3 } = fixture(t);
  let mergeability = "conflicting";
  const pr = {
    host: "github.com",
    repository: "owner/repo",
    number: 338,
    url: "https://github.com/owner/repo/pull/338",
    state: "open",
  };
  t.mock.method(t3, "call", async () => ({ pullRequests: [{ ...pr, mergeability }] }));
  const request = work("conflict", "worker");
  const options = {
    readGithub: async () => {
      throw new Error("offline");
    },
  };
  await syncPullRequests(store, t3, request, options);
  assert.equal(store.get("pull-request-cards", [])[0].mergeState, "DIRTY");
  mergeability = "unknown";
  forgetPullRequestCheck(store, request.id);
  await syncPullRequests(store, t3, request, options);
  assert.equal(store.get("pull-request-cards", [])[0].mergeState, "DIRTY");
  mergeability = "mergeable";
  forgetPullRequestCheck(store, request.id);
  await syncPullRequests(store, t3, request, options);
  assert.equal(store.get("pull-request-cards", [])[0].mergeState, "CLEAN");
});

test("a slow forge refresh keeps concurrent links on this PR and an unrelated PR", async t => {
  const { store, t3 } = fixture(t);
  const pr = (number: number) => ({ host: "github.com", repository: "owner/repo", number,
    url: "https://github.com/owner/repo/pull/" + number });
  t.mock.method(t3, "call", async () => ({ pullRequests: [pr(12)] }));
  await syncPullRequests(store, t3, work("first", "worker-1"), {
    readGithub: async () => {
      rememberNativePullRequests(store, t3, "second", "worker-2",
        { structuredContent: { pullRequests: [pr(12), pr(13)] } });
      return { url: pr(12).url, state: "MERGED" };
    },
  });
  const cards = store.get("pull-request-cards", []);
  assert.equal(cards.length, 2);
  const shared = cards.find(card => card.number === 12)!;
  assert.equal(shared.state, "merged");
  assert.deepEqual(shared.associations?.map(row => row.workId).sort(), ["first", "second"]);
  assert.equal(cards.find(card => card.number === 13)?.workId, "second");
});

test("an in-flight PR refresh cannot restore a shared link removed during the read", async t => {
  const { store, t3 } = fixture(t);
  const pr = { host: "github.com", repository: "org/repo", number: 14, url: "https://github.com/org/repo/pull/14" };
  store.set("work-source:first", { backend: "tot-t3", threadId: "shared", environmentId: "tot-env" } as never);
  store.set("task-pr-links", [{ prId: "github.com/org/repo#14", taskId: "first", url: pr.url, linkedAt: "2026-10-20" }]);
  await syncPullRequests(store, t3, work("first", "shared"), {
    readTotThread: async () => [pr] as never,
    readGithub: async () => {
      store.set("task-pr-links", []);
      return { url: pr.url, state: "OPEN" };
    },
  });
  assert.deepEqual(store.get("pull-request-cards", []), []);
});
