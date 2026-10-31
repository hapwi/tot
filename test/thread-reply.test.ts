import test from "node:test";
import assert from "node:assert/strict";
import { threadReplyCommand } from "../web/src/lib/thread-reply.ts";
import { taskMessage } from "../web/src/lib/task-context.ts";
import { nativeProjection, nativeThread } from "./fixtures/native-projection.ts";

const main = { environmentId: "native", projection: nativeProjection({ thread: nativeThread("tot-main") }) };
const agent = { environmentId: "native", threadId: "worker", title: "Local demo layout" };
const reference = { taskId: "task", title: "Improve the local demo", projectId: "demo", project: "Demo",
  workIds: ["original", "follow-up"], threadIds: ["worker", "contributor"] };

test("thread replies go through Tot with the selected exact task context and a normal user command", () => {
  const command = threadReplyCommand(main as never, agent, "Keep the second card compact.", reference);
  assert.equal(command.threadId, "tot-main");
  assert.equal(command.createdBy, "user");
  assert.equal(command.creationSource, "web");
  const parsed = taskMessage(command.text);
  assert.equal(parsed.text, "Keep the second card compact.");
  assert.deepEqual(parsed.reference, { ...reference, threadIds: ["worker"] });
});

test("historical threads without a current task retain their explicit thread context", () => {
  const command = threadReplyCommand(main as never, agent, "Explain what was shipped.");
  assert.equal(command.threadId, "tot-main");
  assert.match(command.text, /\[Local demo layout\]\(t3-thread:\/\/v1\/worker\)/);
  assert.match(command.text, /Explain what was shipped/);
});

test("reply context cannot cross environments, borrow another task or target Tot as a worker", () => {
  assert.throws(() => threadReplyCommand(main as never, { ...agent, environmentId: "other" }, "Change it"), /environment changed/);
  assert.throws(() => threadReplyCommand(main as never, agent, "Change it", { ...reference, threadIds: ["another-worker"] }), /no longer owns/);
  assert.throws(() => threadReplyCommand(main as never, { ...agent, threadId: "tot-main" }, "Change it"), /environment changed/);
  assert.throws(() => threadReplyCommand(main as never, agent, "  "), /Write a follow-up/);
});
