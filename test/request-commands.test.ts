import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { recordRequestOwner } from "../src/request-owner.ts";
import { requestCommand, translateCommand } from "../src/request-commands.ts";

function store(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-request-commands-"));
  const value = new Store(directory);
  t.after(() => {
    value.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return value;
}

test("request and thread commands route to their guarded operations by request owner", (t) => {
  const s = store(t);
  // Follow-up B was accepted into A's work.
  recordRequestOwner(s, {
    requestId: "B",
    ownerRequestId: "A",
    environmentId: "env",
    threadId: "worker",
    runId: "run",
  });
  const current = { workId: "B", controlWorkId: "B" };
  // A PR Tot opened while answering B links to the request that owns the work.
  assert.deepEqual(
    translateCommand(s, "tot_result", { action: "link-pr", url: "https://github.com/o/r/pull/1" }, current),
    { name: "tot_task_pr", args: { action: "link", taskId: "A", url: "https://github.com/o/r/pull/1" } },
  );
  assert.deepEqual(translateCommand(s, "tot_result", { action: "read-prs" }, current), {
    name: "tot_task_pr",
    args: { action: "read" },
  });
  // A paused-work amendment acts on the owning request with its own command ID.
  const amend = translateCommand(
    s,
    "tot_agent_control",
    { action: "amend", commandId: "c1", changeScope: "Only the logo", evidence: "fix the logo", reason: "User asked" },
    current,
  );
  assert.ok(amend && "name" in amend);
  assert.equal(amend?.name, "tot_task_activity");
  assert.equal(amend?.args.action, "amend");
  assert.equal(amend?.args.taskId, "A");
  assert.equal(amend?.args.requestId, "c1");
  assert.equal(typeof amend?.args.revision, "number");
  // Thread controls for a worker run stay direct.
  assert.equal(translateCommand(s, "tot_agent_control", { action: "pause" }, current), null);
  // Lifecycle commands carry a stable command ID as their idempotency key.
  assert.deepEqual(
    translateCommand(
      s,
      "tot_requests",
      { action: "close-out", commandId: "close-1", reason: "Done", evidence: "close it" },
      current,
    ),
    {
      name: "tot_lifecycle",
      args: { action: "close-out", reason: "Done", evidence: "close it", requestId: "close-1", workId: "B" },
    },
  );
  assert.throws(
    () => translateCommand(s, "tot_requests", { action: "close-out" }, current),
    /stable commandId/,
  );
  const order = translateCommand(s, "tot_requests", { action: "order" }, current);
  assert.ok(order && "name" in order);
  assert.equal(order.name, "tot_followthrough");
  assert.equal(requestCommand({ action: "order" }), true);
  assert.equal(requestCommand({ action: "read" }), false);
  // A result report needs the exact run when the turn concerns no single result.
  assert.throws(
    () => translateCommand(s, "tot_result", { action: "report", threadId: "worker", runId: "run" }, current),
    /exact worker thread run/,
  );
});

test("releasing a hold on work no Main task owns says nothing holds it instead of refusing", (t) => {
  const s = store(t);
  const current = { workId: "project-bot-message", controlWorkId: "main-turn" };
  const released = translateCommand(s, "tot_agent_control",
    { action: "release-hold", requestId: "project-bot-message", commandId: "release-1" }, current);
  assert.ok(released && "result" in released);
  assert.deepEqual((released.result as { held: boolean }).held, false);
  // amend still goes to the guarded task control, which refuses unknown work itself.
  const amend = translateCommand(s, "tot_agent_control",
    { action: "amend", requestId: "project-bot-message", commandId: "amend-1" }, current);
  assert.equal(amend && "name" in amend ? amend.name : null, "tot_task_activity");
});
