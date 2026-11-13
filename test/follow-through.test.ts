import test from "node:test";
import assert from "node:assert/strict";
import { pendingThen, thenText } from "../src/chat/developer-brief.ts";

const store = (values: Record<string, unknown>) =>
  ({
    get: (key: string) => (key in values ? values[key] : null),
  }) as never;

test("a finished worker hands back the steps Tot promised to do itself, by task", () => {
  const values = {
    "work-goal:worker-run": "task-1",
    // eslint-disable-next-line unicorn/no-thenable -- `then` is the task-then record's follow-up step string, not a promise method
    // Persisted follow-through text, never a Promise callback.
    // oxlint-disable-next-line unicorn/no-thenable
    "task-then:task-1": {
      // Persisted follow-through text, never a Promise callback.
      // oxlint-disable-next-line unicorn/no-thenable
      then: "Open http://localhost:5181 with tot_browser_open",
      sourceWorkId: "w",
      recordedAt: "now",
    },
  };
  assert.deepEqual(
    pendingThen(store(values), [{ workId: "worker-run", update: { kind: "completed" } }]),
    [{ taskId: "task-1", step: "Open http://localhost:5181 with tot_browser_open" }],
  );
  assert.match(
    thenText(store(values), [{ workId: "worker-run", status: "completed" }]),
    /not finished until you do this yourself.*localhost:5181/,
  );
});

test("a progress update does not use up the promised steps", () => {
  // eslint-disable-next-line unicorn/no-thenable -- `then` is the task-then record's follow-up step string, not a promise method
  const values = {
    // Persisted follow-through text, never a Promise callback.
    // oxlint-disable-next-line unicorn/no-thenable
    "task-then:task": { then: "Open the page", sourceWorkId: "w", recordedAt: "now" },
  };
  assert.deepEqual(
    pendingThen(store(values), [
      { workId: "task", status: "activity", update: { kind: "progress" } },
    ]),
    [],
  );
});

test("tasks without promised steps add nothing to the result turn", () => {
  assert.deepEqual(
    // Persisted follow-through text, never a Promise callback.
    // oxlint-disable-next-line unicorn/no-thenable
    pendingThen(store({ "task-then:other": null }), [{ workId: "other" }, "noise"]),
    [],
  );
  assert.equal(thenText(store({}), [{ workId: "task" }]), "");
});
