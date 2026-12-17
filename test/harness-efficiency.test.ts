import test from "node:test";
import assert from "node:assert/strict";
import { listMcpTools } from "../src/t3.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import type { PendingInput } from "../native-viewers/src/lib/api.ts";
import type { PendingInputConnections } from "../src/pending-input.ts";
import { journalEntry, memoryProfile, rememberFact } from "../src/personal-memory.ts";

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture(t: test.TestContext) {
  const f = coordinatorFixture(t, T3ChatCoordinator),
    chat = f.coordinator;
  const session: ChatProviderSession = {
    id: "session",
    backend: "tot-t3",
    epoch: "epoch",
    environmentId: "tot",
    threadId: "thread",
    projectId: "project",
    state: "idle",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    selection: {
      providerId: "provider",
      providerTitle: "Provider",
      modelId: "model",
      modelTitle: "Model",
    },
  };
  f.store.set("coordinator-backend", "tot-t3");
  f.store.set("chat-current-session", session.id);
  chat.saveSession(session);
  t.mock.method(chat, "pumpBudget", async () => {});
  f.store.put("work", {
    id: "work",
    coordinator_id: "tot",
    project_id: "__workspace__",
    request: "Investigate",
    prompt: "",
    status: "running",
    thread_id: "thread",
    run_id: "run",
    created_at: "2026-10-20",
    updated_at: "2026-10-20",
  });
  f.store.set("provider-input:input", {
    id: "input",
    workId: "work",
    phase: "accepted",
    kind: "user",
  });
  t.mock.method(chat, "source", () => ({ assertCurrent() {}, verify: async () => ({}) }));
  return { ...f, chat, session };
}

test("25 concurrent native calls share one credential-scoped tool catalog; expiry and failures refresh", async (t) => {
  const f = fixture(t);
  let at = Date.now(),
    lists = 0,
    fail = false;
  t.mock.method(Date, "now", () => at);
  const client = {
    rpc: async () => {
      lists++;
      if (fail) throw Error("Offline");
      return { tools: [{ name: "preview_status" }] };
    },
  };
  t.mock.method(f.chat.nativeMcp, "client", () => client);
  const claims = { nativeAuthorizationHeader: "private" };
  await Promise.all(Array.from({ length: 25 }, () => f.chat.nativeMcp.tools(claims)));
  assert.equal(lists, 1);
  const catalog = await f.chat.nativeMcp.catalog(claims);
  const advertised = await f.chat.nativeMcp.advertised(claims);
  assert.equal(await f.chat.nativeMcp.catalog(claims), catalog);
  assert.equal(await f.chat.nativeMcp.advertised(claims), advertised);
  assert.equal(lists, 1);
  at += 30001;
  fail = true;
  await assert.rejects(f.chat.nativeMcp.tools(claims), /Offline/);
  fail = false;
  await f.chat.nativeMcp.tools(claims);
  assert.notEqual(await f.chat.nativeMcp.advertised(claims), advertised);
  assert.equal(lists, 3);
  t.mock.method(f.chat.nativeMcp, "client", () => ({ rpc: client.rpc }));
  await f.chat.nativeMcp.tools(claims);
  assert.equal(lists, 4, "a new credential client cannot reuse the old catalog");
});

test("replayed work states do not write timestamps or notify clients", (t) => {
  const f = fixture(t);
  const before = f.store.readRevision;
  for (let i = 0; i < 1000; i++) f.chat.update("work", { status: "running", error: null });
  assert.equal(f.store.readRevision, before);
  assert.equal(f.chat.work("work").updated_at, "2026-10-20");
  f.chat.update("work", { status: "completed", result: "Done" });
  assert.equal(f.store.readRevision, before + 1);
  assert.equal(f.chat.work("work").result, "Done");
});

test("cleanly ended subscriptions reconnect instead of leaving stale live flags", async (t) => {
  const f = fixture(t),
    calls: string[] = [];
  t.mock.method(f.chat.rpc, "request", async (tag: string) => {
    calls.push(tag);
  });
  f.chat.recover();
  await turn();
  assert.equal(f.chat.subscription, false);
  assert.equal(f.chat.catalogSubscription, false);
  assert.equal(f.chat.synchronized, false);
  f.chat.recover();
  await turn();
  assert.equal(calls.filter((tag) => tag === "orchestration.subscribeThread").length, 2);
  assert.equal(calls.filter((tag) => tag === "subscribeServerConfig").length, 2);
});

test("accepted user input is recovered before an automatic unfinished-request review", (t) => {
  const f = fixture(t);
  f.chat.subscription = f.chat.catalogSubscription = f.chat.synchronized = true;
  f.store.set("work-source:work", { backend: "tot-t3", sessionId: "session" });
  f.store.put("work", { ...f.chat.work("work"), status: "sending" });
  f.store.set("chat-intake:work", { delivery: "start" });
  const dispatched: string[] = [];
  t.mock.method(f.chat, "dispatch", async (work: any) => {
    dispatched.push(work.id);
  });
  const review = t.mock.method(f.chat, "recoverRequests", () => true);
  f.chat.recover();
  assert.deepEqual(dispatched, ["work"]);
  assert.equal(review.mock.callCount(), 0);
});

test("worker questions use the accepted remote environment and reject the same thread on another host", async (t) => {
  const f = fixture(t);
  f.chat.saveSession({
    ...f.session,
    activeInputId: "input",
    activeRunId: "run",
    state: "running",
  });
  f.store.set("connection", { environmentId: "primary" });
  f.store.set("workers:work", [
    { environmentId: "remote", threadId: "worker", runId: "worker-run", status: "waiting" },
  ]);
  const remote: PendingInput = {
    key: "remote-question",
    environmentId: "remote",
    threadId: "worker",
    requestId: "q",
    title: "Question",
    questions: [],
    schemaHash: "schema",
    status: "pending",
    firstSeenAt: "2026-10-20",
  };
  const unrelated: PendingInput = { ...remote, key: "other-question", environmentId: "primary" };
  f.store.set("pending-input-records", [remote, unrelated]);
  const answers: string[] = [];
  f.chat.pendingInputs = {
    refresh: async () => {},
    view: () => [remote, unrelated],
    respond: async (input: { key: string }) => {
      answers.push(input.key);
      return {};
    },
  } as unknown as PendingInputConnections;
  assert.deepEqual(await f.chat.tool("session", "tot_worker_questions", {}), {
    questions: [remote],
  });
  await f.chat.tool("session", "tot_answer_worker_question", {
    key: remote.key,
    schemaHash: "schema",
    answers: {},
  });
  await assert.rejects(
    f.chat.tool("session", "tot_answer_worker_question", {
      key: unrelated.key,
      schemaHash: "schema",
      answers: {},
    }),
    /outside/,
  );
  assert.deepEqual(answers, [remote.key]);
});

test("compact memory retrieval builds one profile and skips discarded conversation searches", async (t) => {
  const f = fixture(t);
  rememberFact(f.store, {
    key: "release.testing",
    category: "decision",
    value: "Test the release candidate before publishing.",
    source: { kind: "user", reference: "user-request" },
  });
  f.chat.saveSession({
    ...f.session,
    activeInputId: "input",
    activeRunId: "run",
    state: "running",
  });
  const queries: string[] = [];
  const prepare = f.store.db.prepare.bind(f.store.db);
  t.mock.method(f.store.db, "prepare", (sql: string) => {
    queries.push(sql);
    return prepare(sql);
  });
  await f.chat.tool("session", "tot_context", { kind: "memory", query: "release" });
  assert.equal(queries.filter((sql) => sql.includes("JOIN memory_facts f")).length, 1);
  assert.equal(queries.filter((sql) => sql.includes("JOIN messages m")).length, 0);
});

test("focused model recall uses its budget for distinct facts and retains both sources", async (t) => {
  const f = fixture(t);
  f.chat.saveSession({ ...f.session, activeInputId: "input", activeRunId: "run", state: "running" });
  for (const index of [1, 2]) {
    rememberFact(f.store, {
      key: `review.${index}`,
      category: "decision",
      value: `reviewanchor ${String(index).repeat(100)}`,
      source: { kind: "user", reference: `user-${index}` },
    });
  }
  const { profile } = await f.chat.tool("session", "tot_context", {
    kind: "memory", query: "reviewanchor",
  }) as { profile: {
    facts: { key: string; source: { reference: string } }[];
    retrieved: { kind: string; entity: string }[];
  } };
  const payload = JSON.stringify(profile);
  const legacy = memoryProfile(f.store, { query: "reviewanchor", budget: 1000 });
  t.diagnostic(`Facts with source: ${legacy.facts.length} -> ${profile.facts.length}, profile bytes: ${Buffer.byteLength(JSON.stringify(legacy))} -> ${Buffer.byteLength(payload)}`);
  assert.deepEqual(legacy.facts.map(({ key }) => key), ["review.1"]);
  assert.ok(Buffer.byteLength(payload) <= 1000);
  assert.deepEqual(profile.facts.map(({ key, source }) => [key, source.reference]), [
    ["review.1", "user-1"], ["review.2", "user-2"],
  ]);
  assert.deepEqual(profile.retrieved, []);
});

test("Main recall by saved key finds the weather default ahead of matching journal notes", async (t) => {
  const f = fixture(t);
  f.chat.saveSession({ ...f.session, activeInputId: "input", activeRunId: "run", state: "running" });
  const source = { kind: "user", reference: "fixture-preference" };
  rememberFact(f.store, { key: "weather.location", category: "preference", value: "Boise", source });
  for (let i = 0; i < 8; i++) journalEntry(f.store, {
    id: `weather-note-${i}`, kind: "note", text: "Weather location weather location weather location", source,
  });
  const recall = async () => (await f.chat.tool("session", "tot_context", {
    kind: "memory", query: "weather.location",
  }) as { profile: { facts: { key: string; value: string }[] } }).profile.facts.map(({ key, value }) => [key, value]);
  assert.deepEqual(await recall(), [["weather.location", "Boise"]]);
});

test("compact recall keeps a different hit as fallback when both full facts cannot fit", (t) => {
  const f = fixture(t);
  for (const index of [1, 2]) {
    rememberFact(f.store, {
      key: `fallback.${index}`,
      category: "decision",
      value: `fallbackanchor ${(index === 1 ? "備" : "考").repeat(68)}`,
      source: { kind: "user", reference: `fallback-user-${index}` },
    });
  }
  const profile = memoryProfile(f.store, { query: "fallbackanchor", budget: 1000, compactRecall: true });
  assert.ok(Buffer.byteLength(JSON.stringify(profile)) <= 1000);
  assert.deepEqual(profile.facts.map(({ key, source }) => [key, source.reference]), [
    ["fallback.1", "fallback-user-1"],
  ]);
  assert.deepEqual(profile.retrieved.map(({ kind, entity }) => [kind, entity]), [
    ["fact", "fallback.2"],
  ]);
});

test("tool discovery includes later pages and fails a repeated cursor without returning a partial catalog", async () => {
  const seen: object[] = [];
  const list = await listMcpTools({
    async rpc(method, params = {}) {
      assert.equal(method, "tools/list");
      seen.push(params);
      return "cursor" in params
        ? { tools: [{ name: "second" }] }
        : { tools: [{ name: "first" }], nextCursor: "next" };
    },
  });
  assert.deepEqual(seen, [{}, { cursor: "next" }]);
  assert.deepEqual(
    list.map((tool) => tool.name),
    ["first", "second"],
  );
  await assert.rejects(
    listMcpTools({ rpc: async () => ({ tools: [], nextCursor: "loop" }) }),
    /repeated/,
  );
});
