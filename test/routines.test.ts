import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { routines } from "../src/routines.ts";

test("routine visibility reads authorized T3 projects and retains actual schedule/result and partial errors", async (t) => {
  const calls: { name: string; args: Record<string, unknown> }[] = [],
    task = {
      scheduledTaskId: "actual-id",
      enabled: false,
      title: "Routine",
      schedule: { type: "interval", everyMs: 3600000 },
      nextRunAt: null,
      lastRunStatus: "succeeded",
    };
  const directory = mkdtempSync(join(tmpdir(), "tot-routines-"));
  const store = new Store(directory),
    t3 = new T3(store);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("discovery", {
    projects: [
      { id: "one", title: "One" },
      { id: "two", title: "Two" },
    ],
  });
  t.mock.method(t3, "call", async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (args.projectId === "two") throw new Error("Unavailable");
    return { tasks: [task] };
  });
  const result = await routines(t3, store);
  assert.equal(result.projects[0]!.tasks[0], task);
  assert.equal(result.projects[0]!.projectTitle, "One");
  assert.equal(result.errors[0].projectId, "two");
  assert.equal(result.timezone, null);
  assert.ok(calls.every((call) => call.name === "list_scheduled_tasks"));
});
