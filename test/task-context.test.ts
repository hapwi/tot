import assert from "node:assert/strict";
import test from "node:test";
import {
  attachTaskReference,
  attachTaskReferences,
  parseTaskReference,
  publicTaskText,
  taskMessage,
} from "../web/src/lib/task-context.ts";

const reference = {
  taskId: "task:exact",
  title: "Restore task UI",
  projectId: "tot",
  project: "Tot",
  workIds: ["work"],
  threadIds: ["thread"],
};

test("task attachment round trips outside visible prose without exposing IDs", () => {
  const sent = attachTaskReference("Please continue.", reference);
  assert.deepEqual(taskMessage(sent), {
    text: "Please continue.",
    reference,
    references: [reference],
  });
  assert.equal(publicTaskText(sent), "Please continue.");
  assert.equal(attachTaskReference(sent, reference), sent);
});

test("existing native task mentions become compact context", () => {
  const mentioned = {
    ...reference,
    title: "Task UI",
    projectId: null,
    project: "",
    workIds: [],
    threadIds: [],
  };
  assert.deepEqual(
    taskMessage("Regarding [Task UI](t3-context://v1/tot-task/tot-task_task%3Aexact)\n\nContinue."),
    { text: "Continue.", reference: mentioned, references: [mentioned] },
  );
  assert.equal(publicTaskText("## Local review\n\nLooks ready."), "Looks ready.");
  assert.equal(
    publicTaskText("Regarding the keyboard, keep it open."),
    "Regarding the keyboard, keep it open.",
  );
  assert.equal(parseTaskReference({ taskId: "x" }), null);
});

test("older generated report markers show as a plain lead-in without touching other text", () => {
  assert.equal(
    publicTaskText("\u{1F535} **In progress** · Tot · Task UI\n> You asked: “x”\n\nWorking."),
    "**In progress**\n> You asked: “x”\n\nWorking.",
  );
  assert.equal(publicTaskText("**Done**\n\nShipped."), "**Done**\n\nShipped.");
  assert.equal(publicTaskText("I love \u{1F535} blue things"), "I love \u{1F535} blue things");
});

test("several attached tasks travel as one list, while one task keeps the original tag", () => {
  const second = { ...reference, taskId: "task:second", title: "Fix the composer" };
  const single = attachTaskReferences("Look at this.", [reference]);
  assert.equal(single, attachTaskReference("Look at this.", reference));
  assert.deepEqual(taskMessage(single).references, [reference]);

  const sent = attachTaskReferences("Look at both.", [reference, second]);
  assert.match(sent, /<tot-task-references>/);
  const read = taskMessage(sent);
  assert.equal(read.text, "Look at both.");
  assert.equal(read.reference, null, "no single task is implied by a list");
  assert.deepEqual(read.references, [reference, second]);
  assert.equal(attachTaskReferences("Unchanged", []), "Unchanged");
});
