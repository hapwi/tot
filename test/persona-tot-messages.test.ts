import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { recordFoundryAuditPage } from "../src/chat/foundry-audit-progress.ts";
import {
  looksUnfinished,
  personaTotReplyTarget,
  PersonaTotMessages,
} from "../src/chat/persona-tot-messages.ts";

const session = {
  id: "session",
  epoch: "epoch",
  environmentId: "env",
  threadId: "tot-main",
  state: "idle",
};

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-tot-"));
  const continuations: unknown[][] = [];
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const dispatched: {
    work: { id: string };
    events: { kind: string; text: string; summary: string }[];
  }[] = [];
  const chat = {
    store,
    session: () => session,
    requireSession: () => session,
    notify: () => {},
    recover: () => {},
    actAs: {
      delivery: { send: async (...args: unknown[]) => { continuations.push(args); } },
      threadIdsOf: (id: string) =>
        id === "nfl-odds" ? ["persona-thread", "tot-project-bot:calendar"] : [],
    },
    personaCollaboration: {
      owner: () => ({
        persona: { id: "nfl-odds", name: "NFL Odds Analyst" },
        run: { id: "run-1" },
      }),
    },
    dispatch: async (work: { id: string }, events: never[]) => {
      dispatched.push({ work, events });
    },
  };
  const messages = new PersonaTotMessages(chat as never);
  const projection = { thread: { id: "persona-thread" } } as never;
  const call = (args: Record<string, unknown>) => messages.call({}, args, projection, () => {});
  t.after(() => messages.close());
  return { store, chat, messages, call, dispatched, continuations };
}

test("replies that stop at a plan, promise, offer or unbuilt work are recognized; results are not", () => {
  // Real endings from the NFL Odds Analyst thread that needed the user to push.
  assert.ok(
    looksUnfinished(
      "Not yet. I'll update the standing instructions and put a simulation workflow in place.",
    ),
  );
  assert.ok(
    looksUnfinished(
      "**The simulator itself is not built or tested yet**, and no simulation was run for the picks.",
    ),
  );
  assert.ok(looksUnfinished("I'd build a play-by-play Monte Carlo model. Want me to start?"));
  assert.ok(looksUnfinished("Yes, I can build and run game simulations using play-by-play data."));
  assert.ok(looksUnfinished("I haven't written a simulation script or built a program yet."));
  assert.equal(
    looksUnfinished(
      "**My pick is Chargers +4.5 for 1u.** Baltimore wins a close game.\n\n**Record:** 0–0–0 settled.",
    ),
    false,
  );
  assert.equal(looksUnfinished("Built `sim.py` and ran 10,000 games: Chargers cover 54%."), false);
  assert.equal(looksUnfinished("```ts\n// I'll refactor later\n```\nDone: all tests pass."), false);
  assert.equal(looksUnfinished(""), false);
});

test("unfinished persona actions trigger follow-through even when accompanied by a result card", () => {
  assert.ok(
    looksUnfinished(
      'I\'m keeping the Black claim pending. We also need a tight end, and I still need to fix the roster-space conflict between that claim and the Strange-for-Marks claim so we have a workable path to getting both.\n\n```tot-result\n{"type":"facts","title":"Week 11 running back need"}\n```',
    ),
  );
  assert.ok(looksUnfinished("The roster is checked. I also need to verify the waiver conflict."));
  assert.ok(
    looksUnfinished("I submitted both claims, but I did not fix the conflict between them."),
  );
  assert.ok(looksUnfinished("I said I was checking the issue, then left it unresolved."));
  assert.ok(looksUnfinished("I reviewed three of the five repositories. Two remain."));
  assert.ok(looksUnfinished("The list covers the posts. His own site still needs review."));
  assert.ok(looksUnfinished("The requested update only covers desktop. Mobile is outstanding."));
  assert.equal(
    looksUnfinished(
      "The claim is pending with Sleeper. It processes on Wednesday; no action is available until then.",
    ),
    false,
  );
  assert.equal(
    looksUnfinished(
      "Resolved the roster-space conflict and submitted both claims. Sleeper confirms both are pending.",
    ),
    false,
  );
});

test("a persona message to Tot is durable, idempotent, capped per run and delivered as a notification", async (t) => {
  const f = fixture(t);
  await assert.rejects(f.call({ kind: "gossip", message: "hi" }), /Choose kind/);
  await assert.rejects(f.call({ kind: "question", message: "hi", threadId: "x" }), /derives/);
  const first = await f.call({ kind: "handoff", message: "Start a project for the simulator." });
  await f.call({ kind: "handoff", message: "Start a project for the simulator." });
  await f.call({ kind: "question", message: "Which league?" });
  await f.call({ kind: "blocked", message: "No play-by-play data source." });
  await assert.rejects(f.call({ kind: "update", message: "Fourth" }), /three messages/);
  assert.equal((first.structuredContent as { queued: boolean }).queued, true);

  assert.equal(f.messages.deliverNext(), true);
  await new Promise((resolve) => setImmediate(resolve));
  const [delivery] = f.dispatched;
  assert.match(delivery.work.id, /^persona-message-/);
  assert.equal(f.store.get(`work-kind:${delivery.work.id}`), "persona-message");
  assert.equal(delivery.events[0].kind, "tot-persona-message");
  assert.equal(delivery.events[0].summary, "NFL Odds Analyst to Tot");
  assert.match(delivery.events[0].text, /Kind: handoff/);
  assert.match(
    delivery.events[0].text,
    /tot_act_as send with id "nfl-odds" and threadId "persona-thread"/,
  );
  assert.match(delivery.events[0].text, /grants no new authority/);
  assert.match(delivery.events[0].text, /Start a project for the simulator\./);
  // Delivered messages are not sent twice; the next pending one goes next.
  assert.equal(f.messages.deliverNext(), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(f.dispatched[1].events[0].text, /Which league\?/);
});

test("follow-through checks fire for unfinished replies, at most twice per user request", (t) => {
  const f = fixture(t);
  const base = {
    personaId: "nfl-odds",
    personaName: "NFL Odds Analyst",
    threadId: "persona-thread",
  };
  assert.equal(
    f.messages.followThrough({
      ...base,
      runId: "r0",
      reply: "Picks saved. Record 0–0.",
      userRequest: true,
    }),
    false,
  );
  const unfinished = "Not yet. I'll put a simulation workflow in place.";
  assert.equal(
    f.messages.followThrough({ ...base, runId: "r1", reply: unfinished, userRequest: true }),
    true,
  );
  assert.equal(
    f.messages.followThrough({ ...base, runId: "r1", reply: unfinished, userRequest: true }),
    false,
  );
  // Tot's nudges continue the chain; a third unfinished reply is left with the user.
  assert.equal(
    f.messages.followThrough({ ...base, runId: "r2", reply: unfinished, userRequest: false }),
    true,
  );
  assert.equal(
    f.messages.followThrough({ ...base, runId: "r3", reply: unfinished, userRequest: false }),
    false,
  );
  // A new user request starts a new chain.
  assert.equal(
    f.messages.followThrough({ ...base, runId: "r4", reply: unfinished, userRequest: true }),
    true,
  );

  assert.equal(f.messages.deliverNext(), true);
  const event = f.dispatched[0].events[0];
  assert.equal(event.summary, "NFL Odds Analyst follow-through");
  assert.match(event.text, /Persona follow-through check/);
  assert.match(
    event.text,
    /If a decision is required, surface it once; if everything is complete, stay quiet/,
  );
});

const auditRequest = {
  personaId: "nfl-odds", personaName: "Calendar", threadId: "tot-project-bot:calendar",
  runId: "run-foundry", reply: "Audited the workspace history.", userRequest: true, sourceWorkId: "audit-1",
};
const auditPage = { action: "audit", cursor: "a".repeat(64), summary: true };

test("Foundry follows verified pages in the existing bot thread without a lead model turn", async (t) => {
  const f = fixture(t);
  const response = auditRequest;
  assert.equal(f.messages.followThrough(response), false);
  recordFoundryAuditPage(f.store, session, response.threadId, response.sourceWorkId, auditPage);
  assert.equal(f.messages.followThrough({ ...response, sourceWorkId: "unrelated" }), false);
  assert.equal(f.messages.followThrough(response), true);
  assert.equal(f.messages.followThrough({ ...response, runId: "other-run" }), false);
  assert.equal(f.messages.deliverNext(), false, "the lead's ordinary model queue is not used");
  const restarted = new PersonaTotMessages(f.chat as never);
  t.after(() => restarted.close());
  assert.equal(restarted.deliverAuditNext(), true);
  assert.equal(restarted.deliverAuditNext(), false, "no duplicate in-flight continuation");
  const [persona, prompt, source, owner, attachments, options] = f.continuations[0]!;
  assert.equal(persona, response.personaId);
  assert.match(String(prompt), /"summary":true/);
  assert.match(String(source), /^foundry-audit-continuation:/);
  assert.equal(owner, response.sourceWorkId);
  assert.deepEqual(attachments, []);
  assert.deepEqual(options, { threadId: response.threadId, continuation: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(restarted.deliverAuditNext(), false);
  assert.equal(f.dispatched.length, 0);
});

test("Foundry accepts real audit progress beyond two pages but never reruns a cursor", async (t) => {
  const f = fixture(t);
  for (const [index, digit] of ["a", "b", "c", "d"].entries()) {
    recordFoundryAuditPage(f.store, session, auditRequest.threadId, auditRequest.sourceWorkId,
      { ...auditPage, cursor: digit.repeat(64) });
    const response = { ...auditRequest, runId: `page-${index}`, userRequest: !index };
    assert.equal(f.messages.followThrough(response), true);
    assert.equal(f.messages.deliverAuditNext(), true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.messages.followThrough({ ...response, runId: `duplicate-${index}` }), false);
  }
  assert.equal(f.continuations.length, 4);
  assert.equal(new Set(f.continuations.map((row) => row[2])).size, 4);
});

test("a lost audit dispatch acknowledgement recovers the same continuation after restart", async (t) => {
  const f = fixture(t);
  const send = t.mock.method(f.chat.actAs.delivery, "send", async (...args: unknown[]) => {
    f.continuations.push(args);
    if (f.continuations.length === 1) throw new Error("Connection lost after enqueue");
  });
  recordFoundryAuditPage(f.store, session, auditRequest.threadId, auditRequest.sourceWorkId, auditPage);
  assert.equal(f.messages.followThrough(auditRequest), true);
  assert.equal(f.messages.deliverAuditNext(), true);
  await new Promise((resolve) => setImmediate(resolve));
  f.messages.close();
  const row = f.store.statement("SELECT key, value FROM settings WHERE key GLOB 'persona-tot-message:*'").get()!;
  const delivery = JSON.parse(String(row.value));
  assert.equal(delivery.phase, "dispatching");
  assert.equal(delivery.attempts, 1);
  f.store.set(String(row.key), { ...delivery, nextAttemptAt: 0 });
  const restarted = new PersonaTotMessages(f.chat as never);
  t.after(() => restarted.close());
  assert.equal(restarted.deliverAuditNext(), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(send.mock.callCount(), 2);
  assert.deepEqual(f.continuations[0], f.continuations[1], "same native deduplication key and exact owner");
  assert.equal(restarted.deliverAuditNext(), false);
});

test("an answered or stopped Foundry audit does not wake the bot again", (t) => {
  const f = fixture(t);
  for (const state of ["completed", "stopped"]) {
    const response = { ...auditRequest, runId: state, sourceWorkId: `audit-${state}` };
    recordFoundryAuditPage(f.store, session, response.threadId, response.sourceWorkId, auditPage);
    assert.equal(f.messages.followThrough(response), true);
    if (state === "completed")
      recordFoundryAuditPage(f.store, session, response.threadId, response.sourceWorkId, null);
    else f.store.set(`stopped-run:${response.runId}`, true);
    assert.equal(f.messages.deliverAuditNext(), false);
  }
  assert.equal(f.continuations.length, 0);
});

test("explicit unfinished work prompts one exact-thread continuation without new authority", async (t) => {
  const f = fixture(t);
  await f.call({ kind: "unfinished", message: "Desktop verified. Run the requested phone check." });
  assert.equal(
    f.messages.followThrough({
      personaId: "nfl-odds",
      personaName: "NFL Odds Analyst",
      threadId: "persona-thread",
      runId: "run-1",
      reply: "Phone verification is outstanding.",
      userRequest: true,
    }),
    false,
  );
  assert.equal(f.messages.deliverNext(), true);
  const id = f.dispatched[0].work.id;
  const target = { action: "send", id: "nfl-odds", threadId: "persona-thread" };
  assert.equal(personaTotReplyTarget(f.store, id, target)?.kind, "unfinished");
  assert.throws(
    () => personaTotReplyTarget(f.store, id, { ...target, threadId: "other-job" }),
    /original, unstopped thread/,
  );
  assert.throws(
    () => personaTotReplyTarget(f.store, id, { ...target, newThread: true }),
    /original, unstopped thread/,
  );
  f.store.set("stopped-run:run-1", true);
  assert.throws(() => personaTotReplyTarget(f.store, id, target), /original, unstopped thread/);
});

test("project bot checks retain the exact request and limit retries independently", (t) => {
  const f = fixture(t);
  const base = {
    personaId: "nfl-odds",
    personaName: "Calendar",
    threadId: "tot-project-bot:calendar",
    sourceWorkId: "phone-message",
    reply: "The iPhone result remains unverified.",
  };
  const requestText = "Verify the iPhone reconnect and attach a screenshot.";
  assert.equal(f.messages.followThrough({
    ...base, runId: "phone", userRequest: true, requestText,
  }), true);
  assert.equal(f.messages.followThrough({
    ...base, runId: "phone-retry", userRequest: false,
  }), true);
  assert.equal(f.messages.followThrough({
    ...base, runId: "desktop", userRequest: true, sourceWorkId: "desktop-message",
  }), true);
  assert.equal(f.messages.followThrough({
    ...base, runId: "phone-third", userRequest: false,
  }), false);

  assert.equal(f.messages.deliverNext(), true);
  assert.match(f.dispatched[0].events[0].text, /Verify the iPhone reconnect and attach a screenshot/);
  const repair = personaTotReplyTarget(f.store, f.dispatched[0].work.id, {
    action: "send",
    id: base.personaId,
    threadId: base.threadId,
  });
  assert.equal(repair?.sourceWorkId, base.sourceWorkId);
});

test("messages from a removed persona thread are not delivered", async (t) => {
  const f = fixture(t);
  f.messages.followThrough({
    personaId: "deleted",
    personaName: "Gone",
    threadId: "old-thread",
    runId: "r1",
    reply: "I'll do it next.",
    userRequest: true,
  });
  assert.equal(f.messages.deliverNext(), false);
  assert.equal(f.dispatched.length, 0);
});

test("a persona reply that stops at a plan leaves Tot a follow-through check; routines do not", async (t) => {
  const { ActAs } = await import("../src/act-as.ts");
  const { PersonaThreads } = await import("../src/chat/persona-threads.ts");
  const { T3ChatClient } = await import("../src/chat/t3-client.ts");
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-follow-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save({ id: "nfl-odds", name: "NFL Odds Analyst", instructions: "Pick games." });
  const checks: Record<string, unknown>[] = [];
  let reply = "Not yet. I'll put a simulation workflow in place.";
  const projection = () => {
    const pending = (store.get<{ messageId: string }[]>("act-as-pending:nfl-odds") ?? [])[0];
    const id = pending?.messageId ?? "none";
    return {
      runs: [{ id: `run-${id}`, status: "completed", userMessageId: id }],
      messages: [
        { id, role: "user", runId: `run-${id}` },
        { id: `reply-${id}`, role: "assistant", runId: `run-${id}`, text: reply, streaming: false },
      ],
      turnItems: [
        {
          id: `reply-${id}`,
          messageId: `reply-${id}`,
          type: "assistant_message",
          runId: `run-${id}`,
          text: reply,
        },
      ],
    };
  };
  const main = {
    store,
    requireSession: () => ({ projectId: "scratch", selection: {} }),
    modelSelection: () => ({}),
    nativeMcp: { bindPersonaBrowser() {} },
    rpc: { request: async () => projection() },
    command: async () => {},
    recordFact: async () => ({}),
    personaTot: { followThrough: (input: Record<string, unknown>) => checks.push(input) },
  };
  t.mock.method(T3ChatClient.prototype, "request", () => new Promise(() => {}));
  t.mock.method(T3ChatClient.prototype, "close", () => {});
  const threads = new PersonaThreads(main as never, actAs);
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const check = () => (threads as unknown as { check(): Promise<void> }).check();

  await threads.send("nfl-odds", "can you run simulations?", "user-message");
  await check();
  assert.equal(checks.length, 1);
  assert.equal(checks[0].personaId, "nfl-odds");
  assert.equal(checks[0].userRequest, true);
  assert.equal(checks[0].reply, reply);

  // A scheduled routine occurrence is the persona's own job; it is not nudged.
  reply = "I'll post tomorrow's picks in the morning.";
  await threads.send("nfl-odds", "Daily picks", undefined, undefined, [], { jobKey: "routine-1" });
  await check();
  assert.equal(checks.length, 1);
});
