import test from "node:test";
import assert from "node:assert/strict";
import { legacyThreadReplyKey, workerReplyReference } from "../web/src/lib/thread-reply.ts";
import {
  messageReply,
  replyContextForProvider,
  replyExcerpt,
  replyRecord,
  stripReplyLink,
  withReplyLink,
} from "../web/src/lib/chat/reply-context.ts";
import type { WorkSummaryItem } from "../web/src/lib/api.ts";

const reply = replyRecord({
  environmentId: "native",
  threadId: "worker",
  messageId: "result",
  runId: "run",
  text: "Ready for review",
});
const task = {
  id: "task",
  title: "Original title",
  current: "Review the demo",
  projectId: "demo",
  project: "Demo",
  workIds: ["original", "follow-up"],
  threads: [
    { threadId: "worker", environmentId: "native" },
    { threadId: "contributor", environmentId: "native" },
  ],
} as WorkSummaryItem;

test("a worker quote adds its exact task and source thread to Tot's normal composer", () => {
  assert.deepEqual(workerReplyReference("native", reply, [task]), {
    taskId: "task",
    title: "Review the demo",
    projectId: "demo",
    project: "Demo",
    workIds: ["original", "follow-up"],
    threadIds: ["worker"],
  });
});

test("quotes cannot borrow a task from another environment or an unrelated worker", () => {
  assert.equal(workerReplyReference("other", reply, [task]), null);
  assert.equal(
    workerReplyReference("native", reply, [
      { ...task, threads: [{ ...task.threads[0], environmentId: "other" }] },
    ]),
    null,
  );
  assert.equal(
    workerReplyReference("native", reply, [
      { ...task, threads: [{ ...task.threads[0], threadId: "unrelated" }] },
    ]),
    null,
  );
  assert.equal(workerReplyReference("native", reply, []), null);
});

test("earlier worker drafts keep their exact environment and thread scoped recovery key", () => {
  assert.equal(
    legacyThreadReplyKey({ environmentId: "native", threadId: "tot-main" }, reply),
    'tot:thread-reply:["native","tot-main","native","worker"]',
  );
});

test("a sent reply retains its exact quote through optimistic send and saved history", () => {
  const quoted = replyRecord({
    environmentId: "native",
    threadId: "main",
    messageId: "original",
    runId: "run",
    text: "**YouTube:** Premium removes most ads.",
  });
  const text = withReplyLink("huh?", [quoted]);
  const optimistic = messageReply(text, { version: 1, records: [quoted] });
  const saved = messageReply(
    text,
    // Exercise the JSON wire/allocation boundary; structuredClone preserves values the wire drops.
    // react-doctor-disable-next-line react-doctor/no-json-parse-stringify-clone
    JSON.parse(JSON.stringify({ version: 1, records: [replyContextForProvider(quoted)] })),
  );
  assert.equal(optimistic?.payload.messageId, "original");
  assert.equal(saved?.payload.messageId, "original");
  assert.equal(replyExcerpt(saved!), "YouTube: Premium removes most ads.");
  assert.equal(stripReplyLink(text), "huh?");
  assert.equal(messageReply("ordinary message", { version: 1, records: [quoted] }), null);
  assert.equal(messageReply(text, { version: 1, records: [reply] }), null);
  assert.equal(messageReply(text, { version: 1, records: [{ ...quoted, payload: null }] }), null);
});
