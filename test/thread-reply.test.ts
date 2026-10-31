import test from "node:test";
import assert from "node:assert/strict";
import { legacyThreadReplyKey, workerReplyReference } from "../web/src/lib/thread-reply.ts";
import { replyRecord } from "../web/src/lib/chat/reply-context.ts";
import type { WorkSummaryItem } from "../web/src/lib/api.ts";

const reply = replyRecord({ environmentId: "native", threadId: "worker", messageId: "result", runId: "run", text: "Ready for review" });
const task = { id: "task", title: "Original title", current: "Review the demo", projectId: "demo", project: "Demo", workIds: ["original", "follow-up"],
  threads: [{ threadId: "worker", environmentId: "native" }, { threadId: "contributor", environmentId: "native" }] } as WorkSummaryItem;

test("a worker quote adds its exact task and source thread to Tot's normal composer", () => {
  assert.deepEqual(workerReplyReference("native", reply, [task]), {
    taskId: "task", title: "Review the demo", projectId: "demo", project: "Demo", workIds: ["original", "follow-up"], threadIds: ["worker"],
  });
});

test("quotes cannot borrow a task from another environment or an unrelated worker", () => {
  assert.equal(workerReplyReference("other", reply, [task]), null);
  assert.equal(workerReplyReference("native", reply, [{ ...task, threads: [{ ...task.threads[0], environmentId: "other" }] }]), null);
  assert.equal(workerReplyReference("native", reply, [{ ...task, threads: [{ ...task.threads[0], threadId: "unrelated" }] }]), null);
  assert.equal(workerReplyReference("native", reply, []), null);
});

test("earlier worker drafts keep their exact environment and thread scoped recovery key", () => {
  assert.equal(legacyThreadReplyKey({ environmentId: "native", threadId: "tot-main" }, reply),
    'tot:thread-reply:["native","tot-main","native","worker"]');
});
