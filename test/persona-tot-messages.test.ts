import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { personaThreadsFixture } from "./fixtures/persona-threads.ts";
import {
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
  const run = { id: "run-1", userMessageId: "user-1" };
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
        run,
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
  return { store, chat, run, projection, messages, call, dispatched, continuations };
}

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

test("a continuation can wake for a distinct pending action after restart, but not repeat the same one", async (t) => {
  const f = fixture(t);
  const first = { kind: "unfinished", message: "Desktop verified. Phone is next.", nextAction: "Verify phone reconnect." };
  const initial = (await f.call(first)).structuredContent as { id: string };
  assert.equal(((await f.call(first)).structuredContent as { id: string }).id, initial.id);
  f.messages.close();
  const restarted = new PersonaTotMessages(f.chat as never);
  t.after(() => restarted.close());
  assert.equal(restarted.deliverNext(), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(restarted.deliverNext(), false);
  assert.match(f.dispatched[0].events[0].text, /Pending action.*Verify phone reconnect/);

  Object.assign(f.run, { id: "run-2", userMessageId: "continued" });
  f.store.set("persona-request-kind:persona-thread:continued", "continuation");
  f.store.set("persona-continuation-parent:persona-thread:continued", initial.id);
  const call = (args: Record<string, unknown>) => restarted.call({}, args, f.projection, () => {});
  await assert.rejects(call({ ...first, nextAction: "VERIFY  phone reconnect" }), /already received/);
  await assert.rejects(call({ kind: "unfinished", message: "More work someday." }), /concrete nextAction/);
  const next = { kind: "unfinished", message: "Reconnect verified. It revealed a missing badge.", nextAction: "Verify the missing badge." };
  await call(next);
  await call(next);
  assert.equal(restarted.deliverNext(), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(restarted.deliverNext(), false);
  assert.equal(f.dispatched.length, 2);
  assert.match(f.dispatched[1].events[0].text, /Pending action.*Verify the missing badge/);
});

test("explicit unfinished work prompts one exact-thread continuation without new authority", async (t) => {
  const f = fixture(t);
  await f.call({ kind: "unfinished", message: "Desktop verified. Run the requested phone check." });
  await assert.rejects(f.call({ kind: "unfinished", message: "A duplicate unfinished notice." }), /already has/);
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

test("messages from a removed persona thread are not delivered", async (t) => {
  const f = fixture(t);
  await f.messages.call({}, { kind: "unfinished", message: "Verify the phone." }, {
    thread: { id: "old-thread" },
  } as never, () => {});
  assert.equal(f.messages.deliverNext(), false);
  assert.equal(f.dispatched.length, 0);
});

test("ordinary persona replies and routines are delivered without a wording-based wake", async (t) => {
  const { ActAs } = await import("../src/act-as.ts");
  const { T3ChatClient } = await import("../src/chat/t3-client.ts");
  const directory = mkdtempSync(join(tmpdir(), "tot-persona-follow-"));
  const store = new Store(directory),
    actAs = new ActAs(directory, store);
  actAs.save({ id: "nfl-odds", name: "NFL Odds Analyst", instructions: "Pick games." });
  const checks: Record<string, unknown>[] = [];
  const replies: string[] = [];
  let reply = "Not yet. I'll put a simulation workflow in place.";
  const projection = () => {
    const pending = (store.get<{ messageId: string }[]>("act-as-pending:nfl-odds") ?? [])[0];
    const id = pending?.messageId ?? "none";
    return {
      thread: { id: "persona-thread", projectId: "scratch" },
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
    recordFact: async ({ text }: { text: string }) => { replies.push(text); return {}; },
    personaTot: { followThrough: (input: Record<string, unknown>) => checks.push(input) },
  };
  t.mock.method(T3ChatClient.prototype, "request", () => new Promise(() => {}));
  t.mock.method(T3ChatClient.prototype, "close", () => {});
  const threads = personaThreadsFixture(main, actAs);
  t.after(() => {
    threads.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const check = () => (threads as unknown as { check(): Promise<void> }).check();

  await threads.send("nfl-odds", "can you run simulations?", "user-message");
  await check();
  assert.equal(checks.length, 0);
  assert.match(replies[0], /put a simulation workflow in place/);

  // A scheduled routine occurrence is the persona's own job; it is not nudged.
  reply = "I'll post tomorrow's picks in the morning.";
  await threads.send("nfl-odds", "Daily picks", undefined, undefined, [], { jobKey: "routine-1" });
  await check();
  assert.equal(checks.length, 0);
});

test("routed project results wait for sibling handoffs and reach Tot once", async t => {
  const f = fixture(t);
  const report = { personaId: "nfl-odds", personaName: "Calendar", threadId: "tot-project-bot:calendar", runId: "first", text: "Created README." };
  f.store.set("act-as-pending:second", [{ summaryFor: { workId: "work", sessionId: session.id, epoch: session.epoch } }]);
  f.messages.queueProjectResult(session as never, "work", report);
  f.messages.queueProjectResult(session as never, "work", report);
  assert.equal(f.messages.deliverNext(), false);
  f.store.set("act-as-pending:second", []);
  f.messages.queueProjectResult(session as never, "work", { ...report, threadId: "persona-thread", runId: "second", text: "Missing folder." });
  assert.equal(f.messages.deliverNext(), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.messages.deliverNext(), false);
  assert.equal(f.dispatched.length, 1);
  const text = f.dispatched[0].events[0].text;
  assert.equal(text.split("Created README.").length, 2);
  assert.match(text, /Missing folder/);
});

test("a project result waits for the active conversation and stays queued across restart", async t => {
  const f = fixture(t);
  const busy = t.mock.method(f.chat, "session", () => ({ ...session, activeRunId: "live", state: "running" }));
  f.messages.queueProjectResult(session as never, "work", {
    personaId: "nfl-odds", personaName: "Calendar", threadId: "tot-project-bot:calendar",
    runId: "checked", text: "The standalone icon is legible.",
  });
  assert.equal(f.messages.deliverNext(), false);
  assert.equal(f.dispatched.length, 0);
  f.messages.close();
  busy.mock.restore();
  const restarted = new PersonaTotMessages(f.chat as never);
  t.after(() => restarted.close());
  assert.equal(restarted.deliverNext(), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(restarted.deliverNext(), false);
  assert.equal(f.dispatched.length, 1);
  assert.match(f.dispatched[0].events[0].text, /The standalone icon is legible/);
});
