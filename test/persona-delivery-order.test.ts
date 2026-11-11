import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { ActAs } from "../src/act-as.ts";
import { PersonaThreads } from "../src/chat/persona-threads.ts";
import { personaInvocation } from "../web/src/lib/persona-routing.ts";

function fixture(t: test.TestContext, replyBeforeAck = false) {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-receipt-"));
  const store = new Store(directory), actAs = new ActAs(directory, store);
  actAs.save({ id: "reviewer", name: "Code Reviewer", instructions: "Review the requested code." });
  let dispatches = 0;
  const main = {
    store, requireSession: () => ({ projectId: "scratch", selection: {} }),
    modelSelection: () => ({}), nativeMcp: { bindPersonaBrowser() {} },
    rpc: { request: async () => ({ runs: [], turnItems: [] }) },
    command: async (command: { type: string; messageId?: string }) => {
      if (command.type !== "message.dispatch") return;
      dispatches++;
      if (replyBeforeAck) {
        // A retained request's completion callback can beat acknowledgement reconciliation.
        store.set(`act-as-result:${command.messageId}`, { delivered: true, runId: "run", messageId: "act-as-reply:run", text: "Finished" });
      }
    },
  };
  const threads = new PersonaThreads(main as never, actAs);
  t.after(() => { threads.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { threads, store, dispatches: () => dispatches };
}

test("a completion that beats a send acknowledgement never reports a future response", async t => {
  const f = fixture(t, true);
  const first = await f.threads.send("reviewer", "Review this", "source");
  assert.equal(first.status, "already_replied");
  assert.equal(first.replyMessageId, "act-as-reply:run");
  assert.equal(first.runId, "run");
  assert.match(first.note!, /already in the conversation/);
  assert.doesNotMatch(first.note!, /will appear|will reply/);
  assert.deepEqual(f.store.get("act-as-pending:reviewer"), []);
  const duplicate = await f.threads.send("reviewer", "Review this", "source");
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.status, "already_replied");
  assert.equal(duplicate.replyMessageId, first.replyMessageId);
  assert.equal(f.dispatches(), 1);
});

test("queued sends retain pending ownership and do not ask Tot to post another acknowledgement", async t => {
  const f = fixture(t);
  const first = await f.threads.send("reviewer", "Review this", "source");
  assert.equal(first.status, "queued");
  assert.match(first.note!, /Do not send a separate acknowledgement/);
  assert.doesNotMatch(first.note!, /will appear|will reply/);
  const pending = f.store.get<{ messageId: string; threadId: string }[]>("act-as-pending:reviewer")!;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].messageId, first.messageId);
  f.store.set(`act-as-result:${first.messageId}`, { delivered: true, runId: "finished", messageId: "act-as-reply:finished", text: "Done" });
  const duplicate = await f.threads.send("reviewer", "Review this", "source");
  assert.equal(duplicate.status, "already_replied");
  assert.equal(duplicate.threadId, first.threadId);
  assert.equal(f.dispatches(), 1);
});

const list = [{ id: "code-reviewer", name: "Code Reviewer" }, { id: "build-in-public", name: "Build in Public" }];
test("explicit persona commands and addressed names override a previously selected persona", () => {
  assert.deepEqual(personaInvocation("/code-reviewer come up with an idea", list, "build-in-public"), { type: "invoke", id: "code-reviewer", command: "code-reviewer" });
  assert.deepEqual(personaInvocation("Code Reviewer, come up with an idea", list, "build-in-public"), { type: "invoke", id: "code-reviewer" });
  assert.deepEqual(personaInvocation("/actas a reviewer", list, "build-in-public"), { type: "create" });
  assert.deepEqual(personaInvocation("/missing-persona do this", list, "build-in-public"), { type: "ordinary" });
});
test("ambiguous addressed names go to Tot instead of an unrelated sticky persona", () => {
  assert.deepEqual(personaInvocation("coder reviewer come up with an idea", list, "build-in-public"), { type: "ordinary" });
  assert.deepEqual(personaInvocation("Come up with an idea", list, "build-in-public"), { type: "invoke", id: "build-in-public" });
  assert.deepEqual(personaInvocation("Discuss Code Reviewer as a name", list), { type: "ordinary" });
  assert.deepEqual(personaInvocation("Code Reviewer, test", [...list, { id: "other-reviewer", name: "Code Reviewer" }], "build-in-public"), { type: "ordinary" });
});
