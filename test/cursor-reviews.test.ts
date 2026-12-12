import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CursorReviews, ORIGIN_HOST } from "../src/cursor-reviews.ts";
import { ReviewQueue, type Ref } from "../src/review-queue.ts";
import { Store } from "../src/store.ts";

const ref: Ref = { host: ORIGIN_HOST, projectId: "p", repository: "team/site", number: 2 };
const sha = "a".repeat(40);
const record = { number: "2", title: "Site", state: "open", head: { ref: "feature", sha },
  base: { ref: "main" }, updatedAt: "2026-12-12T00:00:00Z", changedFiles: "4" };

function setup(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "tot-origin-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
  git("init", "-q");
  git("remote", "add", "origin", "https://origin.cursor.com/team/site.git");
  git("remote", "add", "github", "git@github.com:team/site.git");
  const store = new Store(root);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  return { git, store, projects: [{ id: "p", title: "Site", workspaceRoot: root }] };
}

test("Origin and GitHub keep independent review decisions even at the same number", async t => {
  const { store, projects, git } = setup(t);
  const writes: string[] = [];
  let signedIn = true;
  const cursor = new CursorReviews(async () => projects, async (path, body) => {
    if (!signedIn) throw new Error("Sign in to Cursor");
    if (body) { writes.push(path); return {}; }
    if (path.endsWith("/check-runs")) return { checkRuns: [{ name: "CI", status: "completed", conclusion: "success" }] };
    if (path.includes("/pulls?")) return { pullRequests: [record, { ...record, number: 3, draft: true }] };
    return record;
  });
  const github = { ...await cursor.detail(ref), host: "github.com", title: "GitHub only",
    headSha: "b".repeat(40), url: "https://github.com/team/site/pull/2" };
  const queue = new ReviewQueue({
    store,
    async list() {
      const page = await cursor.list(projects, { state: "all", limit: 30 });
      return { entries: [...page.entries, github], errors: page.errors };
    },
    detail: r => r.host === ORIGIN_HOST ? cursor.detail(r) : Promise.resolve(github),
    action: (r, action, options) => cursor.action(r, action, options?.expectedHead),
    comment: (r, body) => cursor.comment(r, body),
    projectBot: () => ({ id: "bot", name: "Site" }), send: async () => ({ delivered: true }),
    proofDirectories: [], changed() {},
  });
  const result = await queue.list();
  assert.equal(result.waiting, 2);
  assert.deepEqual(result.items.map(i => i.key).sort(), ["github.com/team/site#2", "origin.cursor.com/team/site#2"]);
  assert.equal((await queue.read(ref)).checks.passed, 1);
  await assert.rejects(queue.approve(ref, github.headSha), /changed/);
  await queue.reject(ref, sha, "Adjust spacing");
  assert.equal((await queue.list()).waiting, 1);
  assert.deepEqual(writes, ["/repos/team/site/pulls/2/comments"]);
  await queue.reopen(ref, sha);
  await queue.approve(ref, sha);
  assert.deepEqual(writes, ["/repos/team/site/pulls/2/comments", "/repos/team/site/pulls/2/merge"]);
  signedIn = false;
  const partial = await queue.list();
  assert.equal(partial.items[0]?.key, "github.com/team/site#2");
  assert.equal(partial.errors.length, 1);
  git("remote", "remove", "origin");
  await assert.rejects(cursor.detail(ref), /registered/);
});

test("Origin list respects its own continuation and merge window", async t => {
  const { projects } = setup(t);
  const cursor = new CursorReviews(async () => projects, async path => {
    if (!path.includes("pageToken=")) return { nextPageToken: "a+b", pullRequests: [] };
    assert.match(path, /pageToken=a%2Bb/);
    return { pullRequests: [{ ...record, mergedAt: "2026-12-10T00:00:00Z" },
      { ...record, number: 5, mergedAt: "2026-12-11T00:00:00Z" }] };
  });
  const query = { state: "merged" as const, limit: 2,
    mergedBetween: { from: "2026-12-10T00:00:00Z", before: "2026-12-11T00:00:00Z" } };
  const first = await cursor.list(projects, query);
  const second = await cursor.list(projects, { ...query, cursors: first.nextCursors });
  assert.deepEqual(second.entries.map(p => p.number), [2]);
});
