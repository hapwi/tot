import test from "node:test";
import assert from "node:assert/strict";
import {
  acknowledge,
  baseline,
  catchUpEntries,
  observe,
  readReturnRecord,
  resume,
  returnKey,
  writeReturnRecord,
  threadNews,
} from "../web/src/lib/outcomes.ts";
import {
  finishedRunSignatures,
  moodDelay,
  newlySettled,
  rawMood,
} from "../web/src/lib/companion-mood.ts";
/** One of Tot's top-level native threads, as the agent list reports it. */
const thread = (threadId: string, status: string, changes: Record<string, unknown> = {}) => ({
  threadId,
  environmentId: "env",
  title: `Thread ${threadId}`,
  projectTitle: "Web",
  status,
  runId: `${threadId}-run`,
  completedAt: status === "running" ? null : "2026-10-25T10:00:00.000Z",
  ownedByTot: true,
  parentThreadId: null,
  attention: null,
  ...changes,
});

test("catch-up reads native thread runs: unseen news only, questions first, open questions stay open", () => {
  const done = thread("done", "completed");
  const asking = thread("asking", "running");
  const old = thread("old", "completed");
  const running = thread("busy", "running");
  const child = thread("child", "completed", { parentThreadId: "done" });
  let record = baseline(threadNews([old], []));
  assert.deepEqual(catchUpEntries(threadNews([old], []), record), []);
  const news = threadNews([done, asking, old, running, child], [{ threadId: "asking" }]);
  const entries = catchUpEntries(news, record);
  // Running threads and private children are not news; a waiting question comes first.
  assert.deepEqual(
    entries.map((entry) => entry.id),
    ["env:asking", "env:done"],
  );
  assert.equal(entries[0]!.outcome.needsYou, true);
  record = acknowledge(record, entries);
  assert.deepEqual(catchUpEntries(news, record), []);
  // A new run on the same thread is news again; the same run is not.
  const rerun = threadNews([{ ...done, runId: "done-run-2" }], []);
  assert.deepEqual(
    catchUpEntries(rerun, record).map((entry) => entry.id),
    ["env:done"],
  );
  assert.equal(threadNews([thread("x", "failed")], [])[0]!.outcome.state, "failed");
  // Dismissal never answers the question: the thread still reports it.
  assert.equal(threadNews([asking], [{ threadId: "asking" }])[0]!.outcome.needsYou, true);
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
  const done = thread("done", "completed");
  const asking = thread("asking", "running", { attention: "question" });
  // First visit: what exists is the baseline. Threads that finish while the user is here are seen.
  let record = resume(null, threadNews([done], []), 1_000);
  assert.deepEqual(record.shown, []);
  record = observe(record, threadNews([done, asking], []), 2_000);
  assert.deepEqual(catchUpEntries(threadNews([done, asking], []), record), []);
  // A thread finishes during an absence; the user returns after more than a minute.
  const later = thread("later", "completed");
  const news = threadNews([done, asking, later], []);
  record = resume(record, news, 2_000 + 61_000);
  assert.deepEqual(record.shown, ["env:later"]);
  // The composer moving to the overlay remounts the catch-up there: same list, nothing re-collected.
  const moved = resume(observe(record, news, 63_500), news, 64_000);
  assert.deepEqual(moved.shown, ["env:later"]);
  assert.deepEqual(
    catchUpEntries(news, moved, new Set(moved.shown)).map((entry) => entry.id),
    ["env:later"],
  );
  // Dismissal in either document clears it for both.
  const dismissed = acknowledge(moved, catchUpEntries(threadNews([later], []), moved));
  assert.deepEqual(dismissed.shown, []);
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
  // Only native evidence waits: a pending question or approval, or an owned thread that asks.
  assert.equal(
    rawMood({
      foreground: false,
      waiting: false,
      background: false,
      agents: [{ ownedByTot: true, attention: "question", runId: "r", status: "running" }],
    }),
    "waiting",
  );
  assert.ok(moodDelay("idle", "working") > 0);
  assert.ok(moodDelay("working", "idle") > moodDelay("idle", "working"));
  const agent = (threadId: string, status: string) => ({
    ownedByTot: true,
    threadId,
    runId: `${threadId}-run`,
    status,
    completedAt: status === "completed" ? "2026-10-25T10:00:00.000Z" : null,
  });
  const first = finishedRunSignatures([agent("a", "completed"), agent("b", "running")]);
  assert.deepEqual(newlySettled(null, first), []);
  const next = finishedRunSignatures([agent("a", "completed"), agent("b", "completed")]);
  assert.deepEqual(newlySettled(new Set(first), next), ["b|b-run|2026-10-25T10:00:00.000Z"]);
  assert.deepEqual(newlySettled(new Set(next), next), []);
});
