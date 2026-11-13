import type { ChatMessage } from "../web/src/lib/api.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { LiveThread } from "../src/chat/live.ts";
import {
  applyThreadFrame,
  EMPTY_LIVE_THREAD,
  retireLiveThread,
} from "../web/src/lib/live-thread.ts";

test("native work start drives the timer; steering retains exact activity ownership", () => {
  const live = new LiveThread();
  live.reset("thread");
  const run = {
    id: "run",
    threadId: "thread",
    userMessageId: "request",
    status: "running",
    requestedAt: "2026-10-19T08:00:00Z",
    startedAt: "2026-10-19T09:00:00Z",
    workStartedAt: "2026-10-19T09:01:00Z",
  } as const;
  live.run(run, (id) => id);
  live.message(
    {
      id: "steer",
      threadId: "thread",
      runId: "run",
      role: "user",
      text: "correction",
      streaming: false,
      createdAt: "2026-10-19T09:01:00Z",
    },
    {},
    (id) => id,
  );
  live.run(run, (id) => id);
  live.turnItem(
    {
      id: "thinking",
      threadId: "thread",
      runId: "run",
      type: "reasoning",
      text: "private reasoning",
      status: "running",
    },
    {},
    (id) => id,
  );
  assert.equal(live.snapshot().runs[0].startedAt, run.workStartedAt);
  assert.equal(live.snapshot().activity[0].workId, "steer");
  assert.equal(JSON.stringify(live.snapshot()).includes("private reasoning"), false);
});

test("hydrated live completion clears the run while retaining unsaved streaming output", () => {
  const run = { id: "run", userMessageId: "request", workId: "request", status: "running" };
  let state = applyThreadFrame(EMPTY_LIVE_THREAD, {
    type: "snapshot",
    threadId: "thread",
    runs: [run],
    replies: [],
    activity: [],
  });
  assert.equal(state.ready, true);
  assert.equal(state.runs[0].restored, true);
  const reply = {
    id: "reply",
    runId: "run",
    workId: "request",
    text: "Hey",
    streaming: true,
    createdAt: "now",
  };
  state = applyThreadFrame(state, { type: "reply", reply });
  state = applyThreadFrame(state, { type: "append", id: "reply", base: 3, text: "!" });
  state = applyThreadFrame(state, { type: "run", run: { ...run, status: "completed" } });
  assert.deepEqual(state.runs, []);
  assert.equal(state.replies[0].text, "Hey!");
  assert.equal(retireLiveThread(state, new Map(), []).replies.length, 1);
  assert.equal(
    retireLiveThread(
      state,
      new Map<string, ChatMessage>([
        ["reply", { id: "reply", role: "assistant", text: "Hey!", created_at: "now" }],
      ]),
      [],
    ).replies.length,
    0,
  );
});

test("finished activity retires against saved data regardless of its steering owner", () => {
  const state = {
    ...EMPTY_LIVE_THREAD,
    activity: [{ itemId: "thinking", runId: "run", workId: "steer", title: "Thinking" }],
  };
  assert.equal(retireLiveThread(state, new Map(), []).activity.length, 1);
  assert.equal(
    retireLiveThread(state, new Map(), [
      {
        id: "request",
        request: "Retained request",
        status: "completed",
        created_at: "2026-10-19T09:00:00Z",
        updated_at: "2026-10-19T09:01:00Z",
        activity: [],
        threadActivity: [{ itemId: "thinking", title: "Thinking" }],
      },
    ]).activity.length,
    0,
  );
});

test("provider wait and first tool timing use the native run, not the original delegated-work timer", (t) => {
  const prior = process.env.TOT_HARNESS_PERFORMANCE;
  t.after(() => {
    if (prior === undefined) delete process.env.TOT_HARNESS_PERFORMANCE;
    else process.env.TOT_HARNESS_PERFORMANCE = prior;
  });
  process.env.TOT_HARNESS_PERFORMANCE = "1";
  const metrics: { phase: string; durationMs: number }[] = [];
  t.mock.method(console, "info", (line: string) => metrics.push(JSON.parse(line)));
  const live = new LiveThread();
  live.reset("thread");
  live.run(
    {
      id: "run",
      threadId: "thread",
      status: "running",
      startedAt: "2026-10-26T15:00:00Z",
      workStartedAt: "2026-10-26T14:00:00Z",
    },
    () => "request",
  );
  const item = {
    id: "tool",
    threadId: "thread",
    runId: "run",
    type: "dynamic_tool",
    status: "running",
    startedAt: "2026-10-26T15:05:00Z",
    updatedAt: "2026-10-26T15:05:00Z",
  } as const;
  live.turnItem(item, {}, () => "request");
  live.turnItem({ ...item, status: "completed" }, {}, () => "request");
  assert.deepEqual(
    metrics.map(({ phase, durationMs }) => [phase, durationMs]),
    [
      ["first_provider_event", 300000],
      ["first_tool", 300000],
    ],
  );
  live.reset("thread");
  live.run(
    { id: "run", threadId: "thread", status: "running", startedAt: "2026-10-26T15:00:00Z" },
    () => "request",
    false,
  );
  live.turnItem(item, {}, () => "request", false);
  live.turnItem({ ...item, status: "completed" }, {}, () => "request");
  assert.equal(metrics.length, 2, "reconnect snapshots cannot relog an earlier first event");
});
