import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import type { WorkRow } from "../src/shared/records.ts";
import { syncPullRequests, githubSnapshot, pullRequestIdentity } from "../src/pull-requests.ts";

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
  store.set("pr-check:request-a", null);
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
