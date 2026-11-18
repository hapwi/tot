import test from "node:test";
import assert from "node:assert/strict";
import {
  acknowledge,
  baseline,
  catchUpEntries,
  inlineOutcome,
  observe,
  readReturnRecord,
  resume,
  returnKey,
  settledSignatures,
  taskOutcome,
  writeReturnRecord,
} from "../web/src/lib/outcomes.ts";
import { moodDelay, needsUser, newlySettled, rawMood } from "../web/src/lib/companion-mood.ts";
import type { PendingInput, WorkSummaryItem } from "../web/src/lib/api.ts";

const item = (input: Partial<WorkSummaryItem> = {}): WorkSummaryItem => ({
  id: "task-1",
  title: "Improve mobile signup",
  project: "Web",
  projectId: "web",
  state: "done",
  label: "Done",
  reason: null,
  next: null,
  progress: null,
  asked: "Get mobile signup ready for review",
  updatedAt: "2026-10-25T10:00:00.000Z",
  finishedAt: "2026-10-25T10:00:00.000Z",
  threadId: "worker-1",
  workIds: ["task-1"],
  followUps: 0,
  threads: [
    {
      threadId: "worker-1",
      link: "t3-thread://v1/worker-1",
      title: "Mobile signup",
      status: "completed",
      provider: null,
      model: null,
    },
  ],
  pullRequests: [],
  shipments: [],
  remaining: [],
  ...input,
});

const pr = {
  id: "pr-1",
  url: "https://github.com/acme/web/pull/42",
  repository: "acme/web",
  number: 42,
  title: "Mobile signup polish",
  state: "open",
  isDraft: false,
  checks: { total: 3, passed: 3, failed: 0, pending: 0 },
  live: true,
};

const question = (threadId = "worker-1"): PendingInput => ({
  key: `question:${threadId}`,
  environmentId: "env",
  threadId,
  requestId: "request-1",
  title: "Mobile signup",
  questions: [{ id: "q", header: "Heading", question: "Keep the old heading?", options: [] }],
  status: "pending",
  firstSeenAt: "2026-10-25T10:00:00.000Z",
});

test("a catch-up includes the decision recommendation and drops it after resolution", () => {
  const review = item({
    state: "ready-to-test",
    review: {
      kind: "decision",
      needs: "Keep the old heading?",
      recommendation: "Use the shorter heading.",
    },
  });
  assert.deepEqual(taskOutcome(review)!.waiting, [
    "Keep the old heading?",
    "Tot recommends: Use the shorter heading.",
  ]);
  assert.deepEqual(taskOutcome({ ...review, state: "done", review: null })!.waiting, []);
});

test("review-ready work is never described as shipped", () => {
  const outcome = taskOutcome(
    item({
      state: "ready-to-test",
      label: "Ready to test",
      result: "## Result\n\nTightened the **signup** form and [error states](https://x.test).",
      review: { kind: "decision", needs: "Choose whether to keep the old heading" },
      pullRequests: [pr],
    }),
  )!;
  assert.equal(outcome.status, "Ready for review");
  assert.equal(outcome.shipment, "Not shipped");
  assert.equal(outcome.changed, "Tightened the signup form and error states.");
  assert.deepEqual(outcome.waiting, ["Choose whether to keep the old heading"]);
  assert.equal(outcome.needsYou, true);
  assert.deepEqual(outcome.links, [
    {
      kind: "pull-request",
      url: pr.url,
      label: "#42",
      detail: "Open · checks passed",
      title: "Mobile signup polish",
    },
  ]);
});

test("a shipment is named only from verified receipts", () => {
  const merged = taskOutcome(item({ pullRequests: [{ ...pr, state: "MERGED" }] }))!;
  assert.equal(merged.shipment, "Not shipped");
  assert.equal(
    merged.links[0]!.kind === "pull-request" && merged.links[0]!.detail,
    "Merged · checks passed",
  );
  const shipped = taskOutcome(
    item({
      state: "shipped",
      label: "Shipped in 1.4.0",
      shipments: [
        {
          version: "1.4.0",
          shippedAt: "2026-10-25T11:00:00.000Z",
          commitUrl: "https://github.com/acme/web/commit/abc",
        },
      ],
    }),
  )!;
  assert.equal(shipped.status, "Shipped in 1.4.0");
  assert.equal(shipped.shipment, null);
  assert.deepEqual(shipped.links, [
    { kind: "shipment", url: "https://github.com/acme/web/commit/abc", label: "v1.4.0" },
  ]);
  // Research with no PR or release says nothing about shipping.
  assert.equal(taskOutcome(item({ result: "Found the cause." }))!.shipment, null);
});

test("the outcome describes the worker's result before its internal assessment evidence", () => {
  const outcome = taskOutcome(
    item({
      activity: "Improved booking lists and payment details.",
      result: "Read exact successful terminal and reconciled request closeout.",
    }),
  )!;
  assert.equal(outcome.changed, "Improved booking lists and payment details.");
});

test("work in motion has no outcome, and ordinary empty results stay out of the conversation", () => {
  assert.equal(taskOutcome(item({ state: "working", label: "Working" })), null);
  assert.equal(taskOutcome(item({ state: "done", isWorking: true })), null);
  assert.equal(taskOutcome(item({ state: "held", label: "On hold" })), null);
  assert.equal(inlineOutcome(taskOutcome(item())), false);
  assert.equal(inlineOutcome(taskOutcome(item({ result: "Fixed it." }))), true);
  // A question without a result is already shown by the pending-input panel.
  assert.equal(inlineOutcome(taskOutcome(item({ state: "needs-input" }), [question()])), false);
});

test("failures show their reason and questions attach to their own task", () => {
  const failed = taskOutcome(
    item({ state: "failed", label: "Failed", reason: "Tests failed on CI.", result: "Partial" }),
  )!;
  assert.equal(failed.changed, "Tests failed on CI.");
  const asked = taskOutcome(item({ state: "needs-input", label: "Needs your input" }), [
    question(),
    question("other"),
  ])!;
  assert.deepEqual(asked.waiting, ["Keep the old heading?"]);
  assert.equal(asked.needsYou, true);
});

test("catch-up shows only unseen news, decisions first, and dismissal keeps open decisions on the task", () => {
  const ready = item({
    id: "ready",
    state: "ready-to-test",
    label: "Ready to test",
    review: { kind: "decision", needs: "Pick a heading" },
  });
  const done = item({ id: "done", result: "Fixed it." });
  const old = item({ id: "old", result: "Older work." });
  let record = baseline([old], []);
  assert.deepEqual(catchUpEntries([old], [], record), []);
  const entries = catchUpEntries([done, ready, old], [], record);
  assert.deepEqual(
    entries.map((entry) => entry.taskId),
    ["ready", "done"],
  );
  record = acknowledge(record, entries);
  assert.deepEqual(catchUpEntries([done, ready, old], [], record), []);
  // Bookkeeping updates are not news; a new question on the same task is.
  assert.deepEqual(
    catchUpEntries([{ ...done, updatedAt: "2026-10-25T12:00:00.000Z" }], [], record),
    [],
  );
  const asked = { ...done, state: "needs-input" as const, label: "Needs your input" };
  assert.deepEqual(
    catchUpEntries([asked], [question()], record).map((entry) => entry.outcome.waiting),
    [["Keep the old heading?"]],
  );
  // The decision is still on the task after dismissal: only the catch-up line is acknowledged.
  assert.equal(taskOutcome(ready)!.needsYou, true);
  assert.deepEqual(catchUpEntries([done, ready], [], record, new Set(["done"])), []);
});

test("return records are scoped per host and conversation and survive malformed storage", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
  const a = returnKey("host-a", "thread-1");
  const b = returnKey("host-b", "thread-1");
  assert.notEqual(a, b);
  writeReturnRecord(storage, a, { acked: { task: "sig" }, shown: ["task"], seenAt: 5 });
  assert.deepEqual(readReturnRecord(storage, a), {
    acked: { task: "sig" },
    shown: ["task"],
    seenAt: 5,
  });
  assert.equal(readReturnRecord(storage, b), null);
  values.set(b, "{not json");
  assert.equal(readReturnRecord(storage, b), null);
  values.set(b, JSON.stringify({ acked: { task: 3, other: "x" } }));
  assert.deepEqual(readReturnRecord(storage, b), { acked: { other: "x" }, shown: [] });
});

test("one catch-up is shared by the main window and the floating composer", () => {
  const done = item({ id: "done", result: "Fixed it." });
  const ready = item({
    id: "ready",
    state: "ready-to-test",
    label: "Ready to test",
    review: { kind: "decision", needs: "Pick a heading" },
  });
  // First visit: what exists is the baseline. Tasks that land while the user is here are seen.
  let record = resume(null, [done], [], 1_000);
  assert.deepEqual(record.shown, []);
  record = observe(record, [done, ready], [], 2_000);
  assert.deepEqual(catchUpEntries([done, ready], [], record), []);
  // A task lands during an absence; the user returns after more than a minute.
  const later = { ...done, id: "later" };
  record = resume(record, [done, ready, later], [], 2_000 + 61_000);
  assert.deepEqual(record.shown, ["later"]);
  // The composer moving to the overlay remounts the catch-up there: same list, nothing re-collected.
  const moved = resume(
    observe(record, [done, ready, later], [], 63_500),
    [done, ready, later],
    [],
    64_000,
  );
  assert.deepEqual(moved.shown, ["later"]);
  assert.deepEqual(
    catchUpEntries([done, ready, later], [], moved, new Set(moved.shown)).map(
      (entry) => entry.taskId,
    ),
    ["later"],
  );
  // Dismissal in either document clears it for both, without touching the task's decision.
  const dismissed = acknowledge(moved, catchUpEntries([later], [], moved));
  assert.deepEqual(dismissed.shown, []);
  assert.equal(taskOutcome(ready)!.needsYou, true);
});

test("an outcome offers only recorded output, with task details as the fallback", () => {
  const thread = { ...item().threads[0]!, projectId: "web" };
  const preview = { id: "p1", displayWorkId: "chat-work", workId: "task-1", title: "Review notes" };
  const other = { id: "p2", displayWorkId: "chat-other", workId: "elsewhere", title: "Other" };
  assert.deepEqual(taskOutcome(item({ result: "Wrote notes." }), [], [other, preview])!.output, {
    kind: "preview",
    id: "p1",
    title: "Review notes",
  });
  assert.deepEqual(
    taskOutcome(item({ state: "ready-to-test", label: "Ready", threads: [thread] }))!.output,
    { kind: "changes", projectId: "web", threadId: "worker-1", title: "Mobile signup" },
  );
  // Research or other work with no reviewable code and no registered preview has no output.
  assert.equal(taskOutcome(item({ result: "Found it.", threads: [thread] }))!.output, null);
  assert.equal(taskOutcome(item({ state: "ready-to-test", label: "Ready" }))!.output, null);
});

test("the header marble shares persona and owned worker activity, with input taking priority", () => {
  const idle = { foreground: false, waiting: false, background: false };
  const persona = { threads: [{ working: true }] };
  const worker = { ownedByTot: true, status: "running", runId: "run" };
  assert.equal(rawMood({ ...idle, personas: [persona] }), "working");
  assert.equal(rawMood({ ...idle, agents: [worker] }), "working");
  assert.equal(rawMood({ ...idle, agents: [{ ...worker, ownedByTot: false }] }), "idle");
  assert.equal(
    rawMood({ ...idle, personas: [persona], agents: [{ ...worker, attention: "approval" }] }),
    "waiting",
  );
  assert.equal(
    rawMood({ ...idle, foreground: true, personas: [{ threads: [{ attention: "question" }] }] }),
    "waiting",
  );
  assert.equal(
    rawMood({ ...idle, personas: [{ working: true, threads: [{ working: false }] }] }),
    "idle",
  );
});

test("companion mood follows evidence with hysteresis and a one-time settle", () => {
  assert.equal(rawMood({ foreground: true, waiting: true, background: true }), "waiting");
  assert.equal(rawMood({ foreground: true, waiting: false, background: false }), "working");
  assert.equal(rawMood({ foreground: false, waiting: true, background: true }), "waiting");
  assert.equal(rawMood({ foreground: false, waiting: false, background: true }), "working");
  assert.equal(rawMood({ foreground: false, waiting: false, background: false }), "idle");
  assert.equal(
    needsUser(
      [item({ state: "ready-to-test", review: { kind: "user-test", needs: "Try it" } })],
      [],
    ),
    false,
  );
  assert.equal(
    needsUser([item({ state: "ready-to-test", review: { kind: "decision", needs: "Pick" } })], []),
    true,
  );
  assert.equal(needsUser([], [question()]), true);
  assert.equal(needsUser([item({ state: "needs-input" })], []), true);
  assert.ok(moodDelay("idle", "working") > 0);
  assert.ok(moodDelay("working", "idle") > moodDelay("idle", "working"));
  const first = settledSignatures([item({ id: "a" }), item({ id: "b", state: "working" })]);
  assert.deepEqual(newlySettled(null, first), []);
  const next = settledSignatures([item({ id: "a" }), item({ id: "b" })]);
  assert.deepEqual(newlySettled(new Set(first), next), ["b|done|2026-10-25T10:00:00.000Z"]);
  assert.deepEqual(newlySettled(new Set(next), next), []);
});

test("catch-up uses one short honest state while retaining shipment and pending decision details", async () => {
  const { catchUpStatus } = await import("../web/src/lib/outcomes.ts");
  const done = taskOutcome(
    item({
      title: "A long task title that needs to wrap on mobile",
      label: "Done",
      state: "done",
      pullRequests: [pr],
    }),
    [],
  )!;
  assert.equal(catchUpStatus(done), "Done");
  assert.equal(done.shipment, "Not shipped");
  assert.equal(
    catchUpStatus({ ...done, state: "blocked", status: "Closeout pending" }),
    "Needs attention",
  );
  assert.equal(catchUpStatus({ ...done, needsYou: true }), "Needs you");
  assert.equal(catchUpStatus({ ...done, state: "ready-to-test" }), "Ready for review");
});

test("legacy cleanup reasons remain visible in task outcomes", () => {
  const outcome = taskOutcome(
    item({
      remaining: ["Repository or branch changed", { title: "Confirm the result", gate: "check" }],
    }),
  )!;
  assert.deepEqual(outcome.remaining, ["Repository or branch changed"]);
  assert.deepEqual(outcome.waiting, ["Confirm the result"]);
});
