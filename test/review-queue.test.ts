import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ReviewQueue, recordPullEvents, reviewStatus, type Detail, type Ref } from "../src/review-queue.ts";
import { summary } from "../src/github-pull-requests.ts";
import { Store } from "../src/store.ts";

const REF: Ref = { projectId: "p1", host: "github.com", repository: "me/app", number: 7 };

function detail(overrides: Partial<Detail> = {}): Detail {
  return {
    projectId: "p1", projectTitle: "App", repository: "me/app", number: 7, title: "Add dark mode", body: "Body",
    url: "https://github.com/me/app/pull/7", author: { login: "bot" }, state: "open", isDraft: false,
    mergeability: "mergeable", additions: 10, deletions: 2, changedFiles: 3, headBranch: "t3/dark", headSha: "aaa",
    baseBranch: "main", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-09T00:00:00Z", mergedAt: null, closedAt: null,
    checks: [{ name: "ci", status: "success" }], mergeCapabilities: { merge: true, squash: true, rebase: false },
    ...overrides,
  };
}

function queue(t: test.TestContext, current: { detail: Detail },
  entries: Awaited<ReturnType<ConstructorParameters<typeof ReviewQueue>[0]["list"]>>["entries"] = []) {
  const directory = mkdtempSync(join(tmpdir(), "tot-review-"));
  const store = new Store(directory);
  t.after(() => {
    store.close?.();
    rmSync(directory, { recursive: true, force: true });
  });
  const actions: string[] = [];
  const sent: { id: string; text: string; sourceId: string }[] = [];
  const comments: string[] = [];
  const detailReads: Ref[] = [];
  const proofDir = join(directory, "proof");
  mkdirSync(proofDir);
  const review = new ReviewQueue({
    store,
    async list() {
      const d = current.detail;
      return { entries: [{ host: "github.com", repository: d.repository, projectId: d.projectId, projectTitle: d.projectTitle,
        number: d.number, title: d.title, url: d.url, state: d.state, isDraft: d.isDraft, updatedAt: d.updatedAt,
        observedAt: d.observedAt }, ...entries], errors: [] };
    },
    async detail(ref) { detailReads.push(ref); return current.detail; },
    async action(_ref, action, options) {
      actions.push(options?.mergeMethod ? `${action}:${options.mergeMethod}` : action);
      if (action === "merge") current.detail = { ...current.detail, state: "merged" };
      return {};
    },
    async comment(_ref, body) { comments.push(body); return {}; },
    projectBot: (projectId) => (projectId === "p1" ? { id: "bot-p1", name: "App" } : undefined),
    async send(id, text, sourceId) { sent.push({ id, text, sourceId }); return { delivered: true }; },
    proofDirectories: [proofDir],
    changed() {},
  });
  return { review, store, actions, sent, comments, proofDir, detailReads };
}

test("tracked PR events survive missing pages and restart independently of review decisions", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-pull-events-"));
  let store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const draft = { ...detail({ isDraft: true }), host: "github.com" };
  const read = (entries: typeof draft[]) => recordPullEvents(store, "env", new Set(["p1"]), entries);
  assert.deepEqual(read([draft]).map(row => row.state), ["draft"]);
  store.close();
  store = new Store(directory);
  assert.equal(read([])[0]?.state, "draft");
  for (const state of ["open", "closed", "open", "merged"] as const) {
    const rows = read([{ ...draft, isDraft: false, state }]);
    assert.deepEqual(rows.map(row => [row.createdAt, row.state]), [[draft.createdAt, state]]);
  }
  assert.equal(read([draft])[0]?.state, "merged");
  assert.deepEqual(recordPullEvents(store, "env", new Set(), []), []);
  assert.deepEqual(recordPullEvents(store, "other", new Set(["p1"]), []), []);
});

test("active PR refresh scopes worker links and stops polling after a merge", async (t) => {
  const { store } = queue(t, { detail: detail() });
  const pr = { ...detail(), host: "github.com" };
  const now = Date.parse(pr.updatedAt);
  const reads: string[][] = [];
  const links: (Ref & { threadId: string; linkedAt: string; mergedAt?: string })[] = ["a", "b", "a"].map(threadId => ({ ...REF, threadId, linkedAt: pr.updatedAt }));
  const review = new ReviewQueue({
    store,
    workerLinks: env => env === "env" ? [...links,
      { ...REF, threadId: "other", projectId: "p2", linkedAt: pr.createdAt },
      { ...REF, threadId: "fork", repository: "other/app", linkedAt: pr.createdAt },
    ] : [],
    async list(ids) {
      reads.push(ids ?? []);
      return { environmentId: "env", registeredIds: new Set(["p1", "p2"]), entries: [pr], errors: [] };
    },
    async detail() { throw new Error("Activity must not fetch details"); },
    async action() {}, async comment() {}, projectBot: () => undefined,
    async send() { throw new Error(); }, proofDirectories: [], changed() {},
  });
  const refresh = () => review.activity("env", ["p1", "p2"], now);
  const [opened] = await refresh();
  assert.deepEqual(opened && "threadIds" in opened && opened.threadIds, ["a", "b"]);
  assert.deepEqual(review.savedActivity("env", new Set(["p1"])), [opened]);
  assert.deepEqual(review.savedActivity("other", new Set(["p1"])), []);
  assert.deepEqual(review.savedActivity("env", new Set(["p2"])), []);
  assert.equal(reads.length, 1);
  // Native sync observed the merge before the repository listing.
  links[0]!.mergedAt = pr.updatedAt;
  assert.equal((await refresh())[0]?.state, "merged");
  assert.deepEqual(await refresh(), []);
  assert.deepEqual(reads, [["p1"], ["p1"]]);
  delete links[0]!.mergedAt;
  assert.equal((await review.list()).pullEvents[0]?.state, "merged");
  assert.deepEqual(await review.activity("other", ["p1"], now), []);
});

test("a custom PR merge supersedes a cached open list for the same host only", async (t) => {
  const { store } = queue(t, { detail: detail() });
  const pr = { ...detail(), host: "github.com" };
  let environmentId = "other";
  const review = new ReviewQueue({
    store, projectTitle: () => "App",
    async list() { return { environmentId, registeredIds: new Set(["p1"]), entries: [pr], errors: [] }; },
    async detail() { return pr; },
    async action() {}, async comment() {}, projectBot: () => undefined,
    async send() { throw new Error(); }, proofDirectories: [], changed() {},
  });
  const merged = summary({ ...pr, state: "MERGED", mergedAt: pr.updatedAt });
  assert.equal(review.observe("local", "p1", "wrong/app", merged), false);
  assert.equal(review.observe("local", "p1", "me/app", merged), true);
  assert.equal((await review.list()).waiting, 1);
  environmentId = "local";
  recordPullEvents(store, environmentId, new Set(["p1"]), [pr]);
  const page = await review.list();
  assert.equal(page.waiting, 0);
  assert.equal(page.pullEvents[0]?.state, "merged");
  assert.equal(review.observe("local", "p1", "me/app", summary({ ...pr, state: "OPEN" })), false);
});

test("a newly linked worker PR appears before the list catches up and honors a newer list", async (t) => {
  const { store } = queue(t, { detail: detail() });
  const syncedAt = new Date().toISOString();
  const pr = { ...detail(), host: "github.com", updatedAt: syncedAt, checksState: "failing" as const };
  let listed = false;
  const review = new ReviewQueue({
    store, projectTitle: () => "App",
    workerLinks: () => [{ ...pr, threadId: "worker", linkedAt: syncedAt, syncedAt }],
    async list() {
      return { environmentId: "local", registeredIds: new Set(["p1"]), errors: [],
        entries: listed ? [{ ...pr, observedAt: Date.now() + 1, checksState: "passing" as const }] : [] };
    },
    async detail() { return pr; }, async action() {}, async comment() {}, projectBot: () => undefined,
    async send() { throw new Error(); }, proofDirectories: [], changed() {},
  });
  const [row] = (await review.list()).pullEvents;
  assert.deepEqual(row && "threadIds" in row && row.threadIds, ["worker"]);
  assert.equal(row?.checksFailing, true);
  listed = true;
  assert.equal((await review.list()).pullEvents[0]?.checksFailing, false);
});

test("chat resurfaces failures and merges once even when the forge timestamp stays fixed", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-pull-status-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const pr = { ...detail(), host: "github.com" };
  const read = (second: number, checksState: "passing" | "failing", state = "open") =>
    recordPullEvents(store, "env", new Set(["p1"]), [{ ...pr, checksState, state }], undefined,
      Date.parse(pr.updatedAt) + second * 1000)[0]!;
  assert.equal(read(0, "passing").activityAt, pr.createdAt);
  const failure = read(1, "failing");
  assert.equal(failure.checksFailing, true);
  assert.equal(failure.activityAt, "2026-12-09T00:00:01.000Z");
  assert.equal(read(2, "failing").activityAt, failure.activityAt);
  assert.equal(read(3, "passing").checksFailing, false);
  assert.equal(read(4, "failing").activityAt, "2026-12-09T00:00:04.000Z");
  const merged = read(5, "failing", "merged");
  assert.equal(merged.checksFailing, false);
  assert.equal(merged.activityAt, "2026-12-09T00:00:05.000Z");
  assert.equal(read(6, "passing", "merged").activityAt, merged.activityAt);
});

test("chat link observations include exact registered draft and terminal PRs without extra details", async (t) => {
  const at = Date.now() - 1000;
  const current = { detail: detail({ observedAt: at, checks: [{ name: "ci", status: "failure" }] }) };
  const entry = (number: number) => ({ ...REF, host: "github.com", number, title: `PR ${number}`, projectTitle: "App",
    url: `https://github.com/me/app/pull/${number}`, updatedAt: current.detail.updatedAt,
    observedAt: at, isDraft: false, state: "closed" });
  const { review, detailReads } = queue(t, current, [
    { ...entry(8), state: "open", isDraft: true, checksState: "failing" },
    { ...entry(9), state: "merged" },
    entry(10),
    { ...entry(11), observedAt: at - 121_000 },
    { ...entry(12), observedAt: undefined },
    { ...entry(13), observedAt: at + 60_000 },
    { ...entry(14), url: "https://github.com/another/app/pull/14" },
    { ...entry(15), host: "origin.cursor.com" },
  ]);
  const result = await review.list();
  assert.deepEqual(result.items.map(i => i.ref.number), [7]);
  assert.equal(result.waiting, 1);
  assert.deepEqual(detailReads, [REF]);
  assert.deepEqual(result.chatPullRequests.map(pr => [pr.number, pr.state, pr.isDraft, pr.checksFailing, pr.failedChecks, pr.observedAt]), [
    [7, "open", false, true, 1, at], [8, "open", true, true, undefined, at],
    [9, "merged", false, undefined, undefined, at], [10, "closed", false, undefined, undefined, at],
  ]);
});

test("chat link observations favor live work, stay bounded, and ignore incoherent check detail", async (t) => {
  const at = Date.now() - 1000;
  const current = { detail: detail({ observedAt: at, checks: [{ name: "old CI", status: "failure" }] }) };
  const entry = (number: number) => ({ ...REF, host: "github.com", number, title: `PR ${number}`, projectId: "p2", projectTitle: "Another checkout",
    url: `https://github.com/me/app/pull/${number}`, updatedAt: "2026-12-17T00:00:00Z", observedAt: at, isDraft: true, state: "open" });
  const { review, detailReads } = queue(t, current, [
    { ...entry(8), isDraft: false },
    { ...entry(9), state: "closed", isDraft: false, updatedAt: "2026-12-18T00:00:00Z" },
    ...Array.from({ length: 240 }, (_, i) => entry(i + 10)),
  ]);
  const result = await review.list();
  assert.equal(result.chatPullRequests.length, 240);
  assert.ok(result.chatPullRequests.every(pr => pr.state === "open"));
  const eight = result.chatPullRequests.find(pr => pr.number === 8);
  assert.equal(eight?.projectId, "p2");
  assert.equal(eight?.checksFailing, undefined);
  assert.equal(eight?.failedChecks, undefined);
  assert.deepEqual(detailReads.map(ref => ref.number), [8, 7]);
});

test("status follows the decision only while the head it was made on is current", () => {
  assert.equal(reviewStatus({ state: "open", headSha: "a" }), "needs-review");
  assert.equal(reviewStatus({ state: "open", headSha: "a" }, { state: "rejected", headSha: "a", at: "" }), "changes-requested");
  assert.equal(reviewStatus({ state: "open", headSha: "b" }, { state: "rejected", headSha: "a", at: "" }), "updated");
  assert.equal(reviewStatus({ state: "open", headSha: "a" }, { state: "approved", headSha: "a", at: "" }), "merging");
  assert.equal(reviewStatus({ state: "open", headSha: "b" }, { state: "approved", headSha: "a", at: "" }), "needs-review");
  assert.equal(reviewStatus({ state: "merged", headSha: "a" }), "merged");
});

test("approve merges a green pull request, arms auto-merge while checks run, and refuses a moved head", async (t) => {
  const current = { detail: detail() };
  const { review, actions } = queue(t, current);
  await assert.rejects(review.approve(REF, "stale"), /changed since you opened it/);
  assert.deepEqual(await review.approve(REF, "aaa"), { status: "merged" });
  assert.deepEqual(actions, ["merge:squash"]);

  current.detail = detail({ number: 8, checks: [{ name: "ci", status: "pending" }] });
  const pending = { ...REF, number: 8 };
  assert.deepEqual(await review.approve(pending, "aaa"), { status: "merging" });
  assert.deepEqual(actions.slice(1), ["enable-auto-merge:squash"]);
  assert.equal((await review.list()).items[0]!.status, "merging");
});

test("failing checks and conflicts stop an approval unless overridden", async (t) => {
  const current = { detail: detail({ checks: [{ name: "ci", status: "failure" }] }) };
  const { review } = queue(t, current);
  await assert.rejects(review.approve(REF, "aaa"), /Checks are failing/);
  assert.deepEqual(await review.approve(REF, "aaa", true), { status: "merged" });
  current.detail = detail({ mergeability: "conflicting" });
  await assert.rejects(review.approve(REF, "aaa", true), /conflicts with main/);
});

test("reject sends the feedback to the project's bot and returns to review when the branch moves", async (t) => {
  const current = { detail: detail({ autoMergeEnabled: true }) };
  const { review, sent, actions, comments } = queue(t, current);
  await assert.rejects(review.reject(REF, "aaa", "  "), /Say what needs to change/);
  assert.deepEqual(await review.reject(REF, "aaa", "The toggle doesn't persist."), { status: "changes-requested", sentTo: "App" });
  assert.equal(sent[0]!.id, "bot-p1");
  assert.match(sent[0]!.text, /same branch/);
  assert.match(sent[0]!.text, /The toggle doesn't persist\./);
  assert.deepEqual(actions, ["disable-auto-merge"]);
  assert.match(comments[0]!, /Changes requested/);
  assert.equal((await review.list()).items[0]!.status, "changes-requested");
  await assert.rejects(review.approve(REF, "aaa"), /sent this back/);
  assert.deepEqual(actions, ["disable-auto-merge"]);
  current.detail = detail({ headSha: "bbb", updatedAt: "2026-12-10T00:00:00Z" });
  const list = await review.list();
  assert.equal(list.items[0]!.status, "updated");
  assert.equal(list.waiting, 1);
});

test("proof for the pull request is listed and only recorded files are served", async (t) => {
  const { review, store, proofDir } = queue(t, { detail: detail() });
  const sha = "a".repeat(64);
  writeFileSync(join(proofDir, `${sha}.png`), "png-bytes");
  store.set("proof-attachment:tot-proof:x", {
    taskId: "w1", result: { environmentId: "e", threadId: "t", runId: "r", itemId: null },
    pullRequest: "github.com/me/app#7", phase: "posted", recordedAt: "2026-12-09T01:00:00Z",
    files: [{ name: "home.png", mimeType: "image/png", sizeBytes: 9, type: "image", sha256: sha, sourcePath: "/x/home.png" }],
  });
  const read = await review.read(REF);
  assert.deepEqual(read.proof.map((file) => file.id), [`${sha}.png`]);
  assert.equal(review.proofFile(`${sha}.png`).bytes.toString(), "png-bytes");
  assert.throws(() => review.proofFile(`${"b".repeat(64)}.png`), /Unknown proof file/);
  assert.throws(() => review.proofFile("../../etc/passwd"), /Unknown proof file/);
});

test("drafts stay out of review and stopped requests can be retried or cleared", async (t) => {
  const current = { detail: detail({ isDraft: true }) };
  const { review, actions, sent, comments } = queue(t, current);
  assert.equal((await review.list()).items.length, 0);
  await assert.rejects(review.approve(REF, "aaa"), /draft/);
  assert.deepEqual(actions, []);
  await review.reject(REF, "aaa", "Fix the toggle");
  assert.equal((await review.list()).items[0]?.status, "changes-requested");
  await review.reject(REF, "aaa", "Fix the toggle", { comment: false });
  assert.notEqual(sent[0]?.sourceId, sent[1]?.sourceId);
  assert.equal(comments.length, 1);
  await assert.rejects(review.reopen(REF, "old"), /changed/);
  assert.equal((await review.reopen(REF, "aaa")).status, "draft");
  assert.equal((await review.list()).waiting, 0);
  current.detail = detail();
  assert.equal((await review.list()).waiting, 1);
  await review.reject(REF, "aaa", "More changes");
  assert.equal((await review.reopen(REF, "aaa")).status, "needs-review");
  assert.equal((await review.list()).waiting, 1);
});
