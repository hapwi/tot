import test from "node:test";
import assert from "node:assert/strict";
import { syncPullRequests, githubSnapshot, pullRequestIdentity } from "../src/pull-requests.ts";

test("PR references dedupe by host/repository/number, persist ownership and refresh actual host state", async () => {
  const values = new Map(),
    store = {
      get: (key, fallback) => values.get(key) ?? fallback,
      set: (key, value) => values.set(key, value),
    };
  const pr = {
    host: "github.com",
    repository: "owner/repo",
    number: 12,
    url: "https://github.com/owner/repo/pull/12",
    state: "open",
    isDraft: true,
    title: "Feature",
  };
  const t3 = {
    connection: () => ({ environmentId: "regular" }),
    call: async () => ({ pullRequests: [pr, pr] }),
  };
  const work = { id: "request-a", thread_id: "thread-a" };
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
  await syncPullRequests(store, t3, work, options);
  assert.equal(store.get("pull-request-cards").length, 1);
  assert.deepEqual(store.get("pull-request-cards")[0].checks, {
    total: 2,
    passed: 1,
    failed: 0,
    pending: 1,
  });
  values.delete("pr-check:request-a");
  state = "MERGED";
  await syncPullRequests(store, t3, work, options);
  assert.equal(store.get("pull-request-cards")[0].state, "merged");
  assert.equal(store.get("pull-request-cards")[0].workId, "request-a");
  assert.equal(store.get("pull-request-cards")[0].source, "github_live");
});

test("other forges keep their own host and cached state without borrowing GitHub status", async () => {
  const values = new Map(),
    store = {
      get: (key, fallback) => values.get(key) ?? fallback,
      set: (key, value) => values.set(key, value),
    };
  const pr = {
    host: "origin.example",
    repository: "pete/bbp",
    number: 30,
    url: "https://origin.example/pete/bbp/pulls/30",
    state: "merged",
  };
  await syncPullRequests(
    store,
    {
      connection: () => ({ environmentId: "regular" }),
      call: async () => ({ pullRequests: [pr] }),
    },
    { id: "bbp-request", thread_id: "bbp-thread" },
    {
      readGithub: () => {
        throw new Error("Must not use GitHub");
      },
    },
  );
  assert.equal(store.get("pull-request-cards")[0].source, "t3_snapshot");
  assert.equal(store.get("pull-request-cards")[0].checks, null);
  assert.throws(() => pullRequestIdentity({ ...pr, url: "https://github.com/pete/bbp/pull/30" }));
  assert.equal(githubSnapshot({}).checks, null);
});
