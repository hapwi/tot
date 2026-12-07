import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { saveHandoff } from "../src/worker-handoff.ts";
import { taskReviewEvidence } from "../src/task-review.ts";
import { configureTaskEvents, observeTaskEvents, taskEventSettings } from "../src/task-events.ts";
import { rotateRoutineWebhook, verifyRoutineWebhook } from "../src/routine-events.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-review-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return store;
}
test("review evidence is exact-run scoped, separates verified checks, and becomes stale after a push", (t) => {
  const store = fixture(t);
  const worker = { environmentId: "env", threadId: "thread", runId: "run", status: "completed" };
  const card = {
    id: "pr",
    workId: "task",
    linkedThreadId: "thread",
    linkedEnvironmentId: "env",
    headCommit: "a".repeat(40),
    source: "github_live",
  };
  store.set("pull-request-cards", [card] as never);
  const receipt = saveHandoff(
    store,
    { workId: "task", ...worker },
    {
      summary: "Fixed retry handling",
      changedFiles: ["retry.ts"],
      unfinished: [],
      proof: ["wrong-proof"],
      checks: [{ command: "node --test retry.test.ts", result: "passed", evidenceItemId: "item" }],
      risks: ["Remote service not exercised"],
    },
  );
  let review = taskReviewEvidence(store, ["task"], [worker]);
  assert.equal(review[0].freshness, "current");
  assert.equal(review[0].checks[0].verified, false);
  assert.deepEqual(review[0].proofs, []);
  assert.deepEqual(taskReviewEvidence(store, ["task"], [{ ...worker, runId: "other" }]), []);
  store.set(`check-verification:${receipt.receiptId}`, {
    phase: "verified",
    runStatus: "completed",
    checks: [{ itemId: "item", result: "passed" }],
  } as never);
  assert.equal(taskReviewEvidence(store, ["task"], [worker])[0].checks[0].verified, true);
  store.set("pull-request-cards", [{ ...card, headCommit: "b".repeat(40) }] as never);
  review = taskReviewEvidence(store, ["task"], [worker]);
  assert.equal(review[0].freshness, "stale");
  assert.equal(review[0].heads.pr, "a".repeat(40));
  store.set("pull-request-cards", []);
  assert.equal(taskReviewEvidence(store, ["task"], [worker])[0].freshness, "unbound");
});
test("context and ignore never wake; per-task daily ceiling persists and resets the next day", (t) => {
  const store = fixture(t);
  store.put("work", {
    id: "task",
    project_id: "project",
    coordinator_id: "tot",
    request: "Fix it",
    prompt: "",
    status: "waiting_for_workers",
    created_at: "2026-11-13",
    updated_at: "2026-11-13",
  });
  const at = Date.parse("2026-11-13T12:00:00Z");
  configureTaskEvents(store, "task", {
    responses: { checks: "react", review: "context", conflict: "ignore", state: "context" },
    maxReactionsPerDay: 1,
  });
  assert.equal(
    observeTaskEvents(store, "task", "pr", ["review"], "Review arrived", at).reactKinds.length,
    0,
  );
  observeTaskEvents(store, "task", "pr", ["conflict"], "Conflict", at);
  assert.equal(taskEventSettings(store, "task").observations.length, 1);
  assert.deepEqual(observeTaskEvents(store, "task", "pr", ["checks"], "CI failed", at).reactKinds, ["checks"]);
  assert.deepEqual(
    observeTaskEvents(store, "task", "other-pr", ["checks"], "CI failed again", at),
    { reactKinds: [], limited: true },
  );
  assert.deepEqual(
    observeTaskEvents(store, "task", "pr", ["checks"], "CI failed tomorrow", at + 86400000).reactKinds,
    ["checks"],
  );
  assert.throws(
    () => configureTaskEvents(store, "task", { responses: {}, maxReactionsPerDay: 0 }),
    /daily reaction limit/,
  );
});
test("webhook keys authenticate one routine, rotate, and never appear in stored lists", (t) => {
  const store = fixture(t);
  const first = rotateRoutineWebhook(store, "routine");
  assert.equal(verifyRoutineWebhook(store, "routine", `Bearer ${first.secret}`), true);
  assert.equal(verifyRoutineWebhook(store, "other", `Bearer ${first.secret}`), false);
  assert.equal(verifyRoutineWebhook(store, "routine", "Bearer bad"), false);
  const second = rotateRoutineWebhook(store, "routine");
  assert.equal(verifyRoutineWebhook(store, "routine", `Bearer ${first.secret}`), false);
  assert.equal(verifyRoutineWebhook(store, "routine", `Bearer ${second.secret}`), true);
  assert.notEqual(store.get("routine-webhook:routine"), second.secret);
});
