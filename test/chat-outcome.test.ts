import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";

test("terminal Tot runs apply only their own verified project outcome", async (t) => {
  for (const [name, assessment, workerStatus, expected] of [
    ["unassessed worker", null, "completed", "waiting_for_workers"],
    [
      "verified completion",
      { status: "completed", source: { runId: "run" } },
      "completed",
      "completed",
    ],
    ["verified blocker", { status: "blocked", source: { runId: "run" } }, "completed", "blocked"],
    [
      "stale assessment",
      { status: "completed", source: { runId: "previous-run" } },
      "completed",
      "waiting_for_workers",
    ],
    [
      "new worker still running",
      { status: "completed", source: { runId: "run" } },
      "running",
      "waiting_for_workers",
    ],
  ] as const)
    await t.test(name, () => {
      const directory = mkdtempSync(join(tmpdir(), "tot-outcome-"));
      const store = new Store(directory);
      try {
        store.put("work", {
          id: "work",
          project_id: "__workspace__",
          coordinator_id: "c",
          request: "Check the project",
          prompt: "",
          status: "running",
          thread_id: "thread",
          run_id: "run",
          message_id: "message",
          credential_id: null,
          result: "Checked",
          error: null,
          activity: "[]",
          created_at: "today",
          updated_at: "today",
        });
        store.set("chat-message-work:chat:message", "work");
        store.set("chat-message-input:chat:message", "input");
        store.set("provider-input:input", {
          id: "input",
          workId: "work",
          messageId: "message",
          runId: "run",
        });
        store.set("workers:work", [{ runId: "worker-run", status: workerStatus }]);
        if (assessment)
          store.set("provider-outcome:work", {
            ...assessment,
            evidence: "Verified exact worker result.",
          });
        let session = {
          id: "chat",
          threadId: "thread",
          activeInputId: "input",
          activeRunId: "run",
        };
        const c = Object.create(T3ChatCoordinator.prototype);
        Object.assign(c, {
          store,
          session: () => session,
          saveSession: (value: {
            id: string;
            threadId: string;
            activeInputId: string;
            activeRunId: string;
          }) => {
            session = value;
          },
          owns: () => true,
          event() {},
          recover() {},
          blockingPending: () => [],
        });
        c.receiveRun({
          id: "run",
          threadId: "thread",
          userMessageId: "message",
          status: "completed",
        });
        assert.equal(c.work("work").status, expected);
        assert.equal(session.activeRunId, null);
      } finally {
        store.close();
        rmSync(directory, { recursive: true, force: true });
      }
    });
});
