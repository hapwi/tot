import assert from "node:assert/strict";
import test from "node:test";

const references = await import("../web/src/lib/chat/task-references.ts");
const { attachTaskReference } = await import("../web/src/lib/task-context.ts");

const task = {
  taskId: "task-1",
  title: "Old migration",
  projectId: null,
  project: "",
  workIds: [],
  threadIds: [],
};
const referenced = attachTaskReference("what is the status?", task);
const message = (id: string, runId: string, role: "user" | "assistant", text: string) => ({
  id,
  runId,
  role,
  text,
});
const taskOf = (m: ReturnType<typeof message>) =>
  references.messageTotTask(m.text, m.runId, m.id)?.taskId ?? null;

test("a task reference stays with its own message and the replies before a plain follow-up", () => {
  const sent = message("u1", "run:1", "user", referenced);
  const reply = message("a1", "run:1", "assistant", "It is blocked.");
  const steer = message("u2", "run:1", "user", "unrelated question");
  const laterReply = message("a2", "run:1", "assistant", "Unrelated answer.");
  for (const entry of [sent, reply, steer, laterReply]) references.rememberTotTask(entry);
  for (const entry of [sent, reply, steer, laterReply]) references.rememberTotTask(entry);

  assert.equal(taskOf(sent), "task-1");
  assert.equal(taskOf(reply), "task-1");
  assert.equal(taskOf(steer), null);
  assert.equal(taskOf(laterReply), null);
});

test("a plain message in a new run is not attributed, and a user message never inherits its run", () => {
  const plain = message("u3", "run:2", "user", "hello");
  const reply = message("a3", "run:2", "assistant", "hi");
  references.rememberTotTask(plain);
  references.rememberTotTask(reply);
  assert.equal(taskOf(plain), null);
  assert.equal(taskOf(reply), null);

  references.setTotTaskContext([
    { reference: task, status: "working", working: true, label: "Working", runs: ["run:2"] },
  ]);
  assert.equal(taskOf(reply), "task-1");
  assert.equal(taskOf(plain), null);
});

test("old message references use the current name without changing their exact task identity", () => {
  const run = "run:thread:names:ordinal:20";
  const text = attachTaskReference("I have started the changes.", {
    ...task,
    title: "Build a complete",
  });
  references.rememberTotTask(message("a-current-title", run, "assistant", text));
  references.setTotTaskContext([
    {
      reference: { ...task, title: "Redesign trainer app UI" },
      status: "working",
      working: true,
      label: "Working",
      runs: [run],
    },
  ]);
  const value = references.liveTotTask(text, run, "a-current-title")!;
  assert.equal(value.reference.title, "Redesign trainer app UI");
  assert.equal(value.reference.taskId, task.taskId);
  assert.equal(value.live?.status, "working");
});

test("the draft reference is sent once and a removed draft sends nothing", () => {
  references.setTotTask("thread", task);
  assert.match(references.totOutgoingTask("thread", "first"), /<tot-task-reference>/);
  references.setTotTask("thread", null);
  assert.equal(references.totOutgoingTask("thread", "second"), "second");
  assert.equal(references.readTotTask("thread"), null);
});

test("consecutive messages about one task carry its label once", () => {
  const sent = message("g-u1", "run:g1", "user", referenced);
  const ack = message("g-a1", "run:g1", "assistant", "I'll look into it.");
  const work = message("g-a2", "run:g1", "assistant", "Here is what I found.");
  const plain = message("g-u2", "run:g2", "user", "something else");
  const entries = [sent, ack, work, plain];
  for (const entry of entries) references.rememberTotTask(entry);
  references.groupTotTasks(entries);
  const label = (m: ReturnType<typeof message>) =>
    references.liveTotTask(m.text, m.runId, m.id)?.reference.taskId ?? null;
  assert.equal(label(sent), "task-1");
  assert.equal(label(ack), null);
  assert.equal(label(work), null);
  assert.equal(label(plain), null);
});
