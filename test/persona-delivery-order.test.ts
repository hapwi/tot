import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { ActAs } from "../src/act-as.ts";
import { PersonaThreads } from "../src/chat/persona-threads.ts";
import { personaInvocation, retainedPersonaSelection } from "../web/src/lib/persona-routing.ts";
import type { ChatRun } from "../src/chat/contracts.ts";

function fixture(t: test.TestContext, replyBeforeAck = false) {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-receipt-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save({ id: "reviewer", name: "Code Reviewer", instructions: "Review the requested code." });
  let dispatches = 0;
  const messages: {
    type: string;
    messageId?: string;
    context?: unknown;
    deliveryIntent?: string;
    dispatchMode?: unknown;
    modelSelection?: unknown;
  }[] = [];
  const projection: {
    runs: (Pick<ChatRun, "id" | "userMessageId" | "status"> & {
      modelSelection?: ChatRun["modelSelection"];
    })[];
    turnItems: object[];
    messages: object[];
  } = { runs: [], turnItems: [], messages: [] };
  const replies = new Map<string, string>();
  const main = {
    store,
    requireSession: () => ({ projectId: "scratch", selection: {} }),
    modelSelection: () => ({ instanceId: "codex", model: "main-chat-model" }),
    nativeMcp: { bindPersonaBrowser() {} },
    rpc: { request: async () => projection },
    recordFact: async (fact: { messageId: string; text: string }) => {
      replies.set(fact.messageId, fact.text);
      return fact;
    },
    command: async (command: { type: string; messageId?: string; context?: unknown }) => {
      if (command.type !== "message.dispatch") return;
      messages.push(command);
      dispatches++;
      if (replyBeforeAck) {
        // A retained request's completion callback can beat acknowledgement reconciliation.
        store.set(`act-as-result:${command.messageId}`, {
          delivered: true,
          runId: "run",
          messageId: "act-as-reply:run",
          text: "Finished",
        });
      }
    },
  };
  const threads = new PersonaThreads(main as never, actAs);
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { threads, store, messages, projection, replies, dispatches: () => dispatches };
}

test("interactive persona messages steer with the active run's provider and model", async (t) => {
  const f = fixture(t);
  const first = await f.threads.send("reviewer", "Review this", "original");
  assert.deepEqual(f.messages[0]?.modelSelection, {
    instanceId: "codex",
    model: "main-chat-model",
  });
  const activeSelection = {
    instanceId: "claudeAgent",
    model: "active-persona-model",
    options: [{ id: "effort", value: "medium" }],
  };
  f.projection.runs.push({
    id: "active",
    userMessageId: first.messageId!,
    status: "running",
    modelSelection: activeSelection,
  });
  const next = await f.threads.send("reviewer", "Also check the other project", "separate");
  assert.equal(next.threadId, first.threadId);
  assert.equal(f.messages[1]?.deliveryIntent, "auto");
  assert.deepEqual(f.messages[1]?.modelSelection, activeSelection);
});

test("steered persona inputs settle with their shared run", async (t) => {
  const f = fixture(t);
  const first = await f.threads.send("reviewer", "Review this", "original");
  f.projection.runs.push({ id: "active", userMessageId: first.messageId!, status: "running" });
  f.projection.messages.push({ id: first.messageId, role: "user", runId: "active" });
  const followup = await f.threads.send("reviewer", "Focus on the login bug", "followup");
  assert.equal(followup.threadId, first.threadId);
  f.projection.messages.push({ id: followup.messageId, role: "user", runId: "active" });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.equal(f.threads.working("reviewer"), true);
  // A compacted message window may omit the steer after its accepted run was observed.
  f.projection.messages = [];
  f.projection.runs[0]!.status = "completed";
  f.projection.turnItems.push({
    id: "answer",
    type: "assistant_message",
    runId: "active",
    text: "The login bug is fixed.",
  });
  await check();
  assert.equal(f.threads.working("reviewer"), false);
  for (const message of [first, followup]) {
    assert.equal(f.store.get(`act-as-outcome:${message.messageId}`), "completed");
    assert.equal(
      f.store.get<{ delivered: boolean }>(`act-as-result:${message.messageId}`)?.delivered,
      true,
    );
  }
  assert.equal(f.replies.size, 1, "one shared run posts one persona answer");
});

test("scheduled persona jobs retain independent queueing rather than steering the active occurrence", async (t) => {
  const f = fixture(t);
  f.projection.runs.push({ id: "previous", userMessageId: "previous-input", status: "running" });
  await f.threads.send("reviewer", "Scheduled check", "routine-source", undefined, [], {
    jobKey: "daily-check",
  });
  assert.equal(f.messages[0]?.deliveryIntent, undefined);
  assert.deepEqual(f.messages[0]?.dispatchMode, { type: "queue_after_active" });
});

test("a completion that beats a send acknowledgement never reports a future response", async (t) => {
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

test("queued sends retain pending ownership and do not ask Tot to post another acknowledgement", async (t) => {
  const f = fixture(t);
  const first = await f.threads.send("reviewer", "Review this", "source");
  assert.equal(first.status, "queued");
  assert.match(first.note!, /Do not send a separate acknowledgement/);
  assert.doesNotMatch(first.note!, /will appear|will reply/);
  const pending =
    f.store.get<{ messageId: string; threadId: string }[]>("act-as-pending:reviewer")!;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].messageId, first.messageId);
  f.store.set(`act-as-result:${first.messageId}`, {
    delivered: true,
    runId: "finished",
    messageId: "act-as-reply:finished",
    text: "Done",
  });
  const duplicate = await f.threads.send("reviewer", "Review this", "source");
  assert.equal(duplicate.status, "already_replied");
  assert.equal(duplicate.threadId, first.threadId);
  assert.equal(f.dispatches(), 1);
});

const list = [
  { id: "code-reviewer", name: "Code Reviewer" },
  { id: "build-in-public", name: "Build in Public" },
];

test("a persona receives the same quoted reply context as the main conversation", async (t) => {
  const f = fixture(t);
  const context = {
    version: 1 as const,
    records: [
      {
        version: 1,
        contextId: "quote",
        kind: "tot-reply",
        payload: { messageId: "previous", quote: "The previous response" },
      },
    ],
  };
  await f.threads.send("reviewer", "Make this shorter", "source", undefined, [], { context });
  assert.deepEqual(f.messages[0]?.context, context);
  assert.equal(f.dispatches(), 1);
});
test("explicit persona commands and addressed names override a previously selected persona", () => {
  assert.deepEqual(
    personaInvocation("/code-reviewer come up with an idea", list, "build-in-public"),
    { type: "invoke", id: "code-reviewer", command: "code-reviewer" },
  );
  assert.deepEqual(
    personaInvocation("Code Reviewer, come up with an idea", list, "build-in-public"),
    { type: "invoke", id: "code-reviewer" },
  );
  assert.deepEqual(personaInvocation("/actas a reviewer", list, "build-in-public"), {
    type: "create",
  });
  assert.deepEqual(personaInvocation("/missing-persona do this", list, "build-in-public"), {
    type: "ordinary",
  });
});
test("ambiguous addressed names go to Tot instead of an unrelated sticky persona", () => {
  assert.deepEqual(
    personaInvocation("coder reviewer come up with an idea", list, "build-in-public"),
    { type: "ordinary" },
  );
  assert.deepEqual(personaInvocation("Come up with an idea", list, "build-in-public"), {
    type: "invoke",
    id: "build-in-public",
  });
  assert.deepEqual(personaInvocation("Discuss Code Reviewer as a name", list), {
    type: "ordinary",
  });
  assert.deepEqual(
    personaInvocation(
      "Code Reviewer, test",
      [...list, { id: "other-reviewer", name: "Code Reviewer" }],
      "build-in-public",
    ),
    { type: "ordinary" },
  );
});

test("natural requests name their specialist without a slash command", () => {
  for (const text of [
    "Hey Code Reviewer, check this diff",
    "Can you ask Code Reviewer to check this diff?",
    "Please have Code Reviewer check this diff",
    "Tot, ask Code Reviewer to check this diff",
    "I'd like Code Reviewer to check this diff",
    "@Code Reviewer check this diff",
  ]) {
    assert.deepEqual(
      personaInvocation(text, list, "build-in-public"),
      { type: "invoke", id: "code-reviewer" },
      text,
    );
  }
  assert.deepEqual(
    personaInvocation("Robin can you check this?", [{ id: "robin", name: "Robin" }]),
    { type: "invoke", id: "robin" },
  );
  assert.deepEqual(
    personaInvocation("Use C++ Reviewer to check this", [{ id: "cpp", name: "C++ Reviewer" }]),
    { type: "invoke", id: "cpp" },
  );
});

test("questions to Tot and questions about specialists never inherit another recipient", () => {
  for (const text of [
    "Tot, do we have the X extension connected?",
    "hey Dev Tot can you explain this?",
    "Tot, what does /code-reviewer do?",
    "Explain /code-reviewer",
    "Code Reviewer has which tools?",
    "Can Code Reviewer use the X extension?",
    "What did Code Reviewer say?",
    "Don't ask Code Reviewer yet",
    "Explain why you chose Code Reviewer",
  ]) {
    assert.deepEqual(personaInvocation(text, list, "build-in-public"), { type: "ordinary" }, text);
  }
  assert.deepEqual(personaInvocation("X extension is connected?", [{ id: "x", name: "X" }], "x"), {
    type: "ordinary",
  });
  assert.deepEqual(personaInvocation("Ask Code Reviewers to check", list), { type: "ordinary" });
});

test("slash-selected personas remain attached across follow-ups and one-off Tot questions", () => {
  let selected = retainedPersonaSelection(
    personaInvocation("/code-reviewer review this", list),
    null,
  );
  assert.equal(selected, "code-reviewer");
  assert.deepEqual(personaInvocation("Make it shorter", list, selected), {
    type: "invoke",
    id: selected,
  });
  selected = retainedPersonaSelection(
    personaInvocation("Make it shorter", list, selected),
    selected,
  );
  assert.equal(selected, "code-reviewer");
  const question = personaInvocation("Tot, what does that mean?", list, selected);
  assert.deepEqual(question, { type: "ordinary" });
  assert.equal(retainedPersonaSelection(question, selected), "code-reviewer");
  assert.equal(
    retainedPersonaSelection(
      personaInvocation("/build-in-public try this", list, selected),
      selected,
    ),
    "build-in-public",
  );
  assert.equal(
    retainedPersonaSelection(personaInvocation("Code Reviewer, check this", list), null),
    null,
    "named one-off calls do not select a conversation mode",
  );
  assert.equal(retainedPersonaSelection({ type: "create" }, "actas"), null);
});

test("completion does not repost a persona answer already relayed before its last tool finished", async (t) => {
  const f = fixture(t);
  const sent = await f.threads.send("reviewer", "Review this", "source");
  f.projection.runs.push({ id: "active", userMessageId: sent.messageId!, status: "running" });
  f.projection.messages.push({ id: sent.messageId, role: "user", runId: "active" });
  f.projection.turnItems.push({
    id: "answer",
    type: "assistant_message",
    runId: "active",
    text: "Both claims are pending.",
  });
  f.projection.turnItems.push({
    id: "tool",
    type: "command_execution",
    runId: "active",
    status: "completed",
  });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.equal(f.replies.size, 1);
  f.projection.runs[0]!.status = "completed";
  await check();
  assert.equal(f.replies.size, 1, "the same native answer must not become a second final post");
  assert.equal(f.store.get("act-as-pending:reviewer")?.length, 0);
  assert.equal(
    f.store.get<{ messageId: string }>(`act-as-result:${sent.messageId}`)?.messageId,
    "act-as-progress:active:answer",
  );
});

test("a changed final persona answer remains visible after an earlier progress delivery", async (t) => {
  const f = fixture(t);
  const sent = await f.threads.send("reviewer", "Review this", "source");
  f.projection.runs.push({ id: "active", userMessageId: sent.messageId!, status: "running" });
  f.projection.messages.push({ id: sent.messageId, role: "user", runId: "active" });
  f.projection.turnItems.push({
    id: "answer",
    type: "assistant_message",
    runId: "active",
    text: "Both claims are pending.",
  });
  f.projection.turnItems.push({
    id: "tool",
    type: "command_execution",
    runId: "active",
    status: "completed",
  });
  const check = () => (f.threads as unknown as { check(): Promise<void> }).check();
  await check();
  assert.equal(f.replies.size, 1);
  f.projection.turnItems[0]!.text = "One claim changed after verification.";
  f.projection.runs[0]!.status = "completed";
  await check();
  assert.equal(f.replies.size, 2, "new content in the final answer must remain visible");
  assert.equal(f.store.get("act-as-pending:reviewer")?.length, 0);
  assert.equal(
    f.store.get<{ messageId: string }>(`act-as-result:${sent.messageId}`)?.messageId,
    "act-as-reply:active",
  );
});
