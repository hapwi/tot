import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { T3 } from "../src/t3.ts";
import type { InputQuestion } from "../web/src/lib/api.ts";
import { PendingInputs, readPendingInputCollection, validateAnswers } from "../src/pending-input.ts";
import { buildAnswers, resolveAnswer, selectOption } from "../web/src/lib/pending-input.ts";

const questions: InputQuestion[] = [
  {
    id: "choice id",
    header: "Choice",
    question: "Which approach?",
    options: [{ label: "One", value: " one " }, { label: "Two" }],
    allowCustomAnswer: false,
  },
  {
    id: "many",
    header: "More",
    question: "Which parts?",
    options: [{ label: "A", value: " A " }, { label: "B" }],
    multiSelect: true,
    allowCustomAnswer: false,
  },
  {
    id: "text",
    header: "Text",
    question: "Details?",
    options: [],
    initialAnswer: "  exact initial\n",
    allowCustomAnswer: true,
  },
];
const answers = { "choice id": " one ", many: [" A ", "B"], text: "  exact initial\n" };

test("reading worker questions stays available while a worker check stalls and recovers", async (t) => {
  const f = fixture(t);
  const call = f.pending.t3.call.bind(f.pending.t3);
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  t.mock.method(f.pending.t3, "call", async (...args: Parameters<typeof call>) => {
    await gate;
    return Reflect.apply(call, undefined, args);
  });
  f.setOpen(["request"]);
  assert.deepEqual(readPendingInputCollection(f.pending), { requests: [] });
  await Promise.resolve();
  assert.ok(f.pending.polling, "the slow worker is still being checked after the host has replied");
  finish();
  await f.pending.polling;
  const [request] = readPendingInputCollection(f.pending).requests;
  assert.equal(request?.status, "pending");
  assert.deepEqual(request?.questions, questions);
  await Promise.resolve();
  await f.pending.polling;
});

test("legacy question ownership reads environment IDs without hydrating conversation text", (t) => {
  const f = fixture(t);
  f.store.put("work", { ...f.store.all("work")[0], credential_id: null });
  f.store.put("messages", {
    id: "legacy",
    role: "user",
    project_id: "project",
    work_id: "work",
    text: "Long history".repeat(1000),
    created_at: "2026-10-20",
  });
  f.store.set("message-environment:legacy", "env");
  const reads = t.mock.method(f.store, "all");
  assert.ok(f.pending.targets().some((target) => target.threadId === "conversation"));
  assert.equal(
    reads.mock.calls.some((call) => call.arguments[0] === "messages"),
    false,
  );
});

test("a completed co-owner cannot throttle question polling for an active shared worker", async (t) => {
  const f = fixture(t);
  const work = f.store.all("work")[0];
  f.store.put("work", { ...work, status: "running" });
  f.store.set(
    "workers:work",
    f.store.get("workers:work")!.map((worker) => ({ ...worker, status: "running" })),
  );
  f.store.put("work", { ...work, id: "later-completed" });
  f.store.set("work-worker-environment:later-completed", "env");
  f.store.set("workers:later-completed", f.store.get("workers:work"));
  f.setOpen([]);
  await f.pending.refresh();
  f.setOpen(["request"]);
  await f.pending.refresh();
  assert.ok(
    f.pending.view().some((record) => record.threadId === "worker" && record.status === "pending"),
  );
});
test("a task still waiting on long-finished workers does not ask about their threads every pass", async (t) => {
  const f = fixture(t);
  const work = f.store.all("work")[0];
  f.store.put("work", { ...work, status: "waiting_for_workers" });
  const lists = () =>
    f.calls.filter(
      (call) => call.name === "t3_pending_request_list" && call.input.threadId === "worker",
    ).length;
  // Finished a day ago: its run cannot be asking now, so it moves to the slow check.
  f.store.set(
    "workers:work",
    f.store.get("workers:work")!.map((worker) => ({
      ...worker,
      status: "completed",
      completedAt: new Date(Date.now() - 24 * 3600e3).toISOString(),
    })),
  );
  f.setOpen([]);
  await f.pending.refresh();
  await f.pending.refresh();
  assert.equal(lists(), 1, "one check, then the two-minute cadence");
  // A worker that just finished can still leave a question, so it stays on every pass.
  f.store.set(
    "workers:work",
    f.store.get("workers:work")!.map((worker) => ({
      ...worker,
      completedAt: new Date().toISOString(),
    })),
  );
  await f.pending.refresh();
  await f.pending.refresh();
  assert.equal(lists(), 3);
});

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-pending-input-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("connection", { environmentId: "env", credentialId: "credential" });
  store.set("discovery", { projects: [{ id: "project", title: "Tot" }] });
  store.set("work-worker-environment:work", "env");
  store.set("workers:work", [
    {
      environmentId: "env",
      threadId: "worker",
      projectId: "project",
      title: "Existing work",
      status: "completed",
    },
  ]);
  store.put("coordinators", {
    id: "coordinator",
    project_id: "project",
    title: "Tot",
    selection: "{}",
    thread_id: "conversation",
  });
  const now = new Date().toISOString();
  store.put("work", {
    id: "work",
    project_id: "project",
    coordinator_id: "coordinator",
    credential_id: "credential",
    request: "Existing work",
    prompt: "",
    status: "completed",
    created_at: now,
    updated_at: now,
  });
  let open = ["request"];
  let schema: unknown = structuredClone(questions);
  let failed: string | null = null;
  let readFailed = false,
    listFailed = false;
  let beforeRespond: (() => Promise<void>) | undefined;
  let verificationChange: "connection" | "project" | undefined;
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  const t3 = new T3(store);
  t.mock.method(t3, "call", async (name: string, input: Record<string, unknown>) => {
    calls.push({ name, input });
    if (name === "t3_thread_read") {
      if (verificationChange === "connection")
        store.set("connection", { environmentId: "other", credentialId: "other" });
      return {
        thread: {
          projectId: verificationChange === "project" ? "unrelated" : "project",
          title: "Existing work",
          status: "running",
        },
      };
    }
    if (name === "t3_pending_request_list") {
      if (listFailed) throw Error("Offline");
      return { requestIds: input.threadId === "worker" ? [...open] : [] };
    }
    if (name === "t3_pending_request_read") {
      if (readFailed) throw Error("Unreadable");
      return { requestId: input.requestId, questions: schema };
    }
    if (name === "t3_pending_request_respond") {
      if (beforeRespond) await beforeRespond();
      if (failed) throw Error(failed);
      assert.deepEqual(structuredClone(input.answers), answers);
      open = [];
      return { sequence: 42 };
    }
    throw Error(name);
  });
  const pending = new PendingInputs(store, t3);
  return {
    store,
    pending,
    t3,
    calls,
    setOpen: (value: string[]) => {
      open = value;
    },
    setSchema: (value: unknown) => {
      schema = value;
    },
    setFailure: (value: string | null) => {
      failed = value;
    },
    failRead: (value: boolean) => {
      readFailed = value;
    },
    failList: (value: boolean) => {
      listFailed = value;
    },
    setBeforeRespond: (value: () => Promise<void>) => {
      beforeRespond = value;
    },
    changeVerification: (value: typeof verificationChange) => {
      verificationChange = value;
    },
  };
}
function current(f: ReturnType<typeof fixture>) {
  const request = f.pending.view()[0];
  assert.ok(request?.schemaHash);
  return { ...request, schemaHash: request.schemaHash };
}
test("T3 answer semantics preserve provider identities, custom initial whitespace, required and multiple selections", () => {
  assert.equal(resolveAnswer(questions[0], {}), null);
  let draft = selectOption(questions[1], {}, " A ");
  draft = selectOption(questions[1], draft, "B");
  assert.deepEqual(draft.selectedOptionValues, [" A ", "B"]);
  assert.deepEqual(
    structuredClone(
      buildAnswers(questions, {
        "choice id": { selectedOptionValues: [" one "] },
        many: draft,
        text: { customAnswer: answers.text },
      }),
    ),
    answers,
  );
  assert.equal(
    resolveAnswer({ ...questions[2], initialAnswer: undefined }, { customAnswer: "  typed  " }),
    "typed",
  );
  assert.equal(resolveAnswer(questions[2], { customAnswer: answers.text }), answers.text);
  assert.deepEqual(Object.keys(validateAnswers([{ ...questions[0], required: false }], {})), []);
  for (const invalid of [
    { ...answers, "choice id": "one" },
    { ...answers, many: ["unknown"] },
    { ...answers, extra: "injected" },
    { ...answers, many: ["B", "B"] },
  ])
    assert.throws(() => validateAnswers(questions, invalid));
});
test("allowed choices and explanations use a native string without changing selected identities", () => {
  const question = { ...questions[1], allowCustomAnswer: true };
  const draft = {
    combineWithSelection: true,
    customAnswer: "  Keep both for keyboard access.  ",
    selectedOptionValues: [" A "],
  };
  const both = selectOption(question, draft, "B");
  assert.equal(both.customAnswer, draft.customAnswer);
  assert.deepEqual(both.selectedOptionValues, [" A ", "B"]);
  const answer = " A \nB\n\nKeep both for keyboard access.";
  assert.equal(resolveAnswer(question, both), answer);
  assert.equal(validateAnswers([question], { many: answer }).many, answer);
  assert.deepEqual(resolveAnswer({ ...question, allowCustomAnswer: false }, both), [" A ", "B"]);
  assert.equal(
    resolveAnswer(question, { ...both, combineWithSelection: false }),
    "Keep both for keyboard access.",
  );
  assert.deepEqual(resolveAnswer(question, { ...both, customAnswer: "" }), [" A ", "B"]);
});
test("tracked running/terminal message-mode questions surface, respond exactly, persist acknowledgement and deduplicate", async (t) => {
  const f = fixture(t);
  await f.pending.refresh();
  const request = current(f);
  assert.equal(request.threadId, "worker");
  assert.equal(request.status, "pending");
  const input = { key: request.key, schemaHash: request.schemaHash, answers };
  assert.deepEqual(await f.pending.respond(input), { status: "answered", sequence: 42 });
  assert.deepEqual(await f.pending.respond(input), { status: "answered", sequence: 42 });
  assert.equal(f.calls.filter((c) => c.name === "t3_pending_request_respond").length, 1);
  assert.equal(f.pending.view().length, 0);
  assert.equal(f.store.get(`pending-input-attempt:${request.key}`)?.status, "answered");
  await assert.rejects(f.pending.respond({ ...input, answers: { ...answers, text: "changed" } }));
});
test("resolved elsewhere, schema changes, wrong scope and forged keys never forward answers", async (t) => {
  const f = fixture(t);
  await f.pending.refresh();
  const request = current(f);
  const input = { key: request.key, schemaHash: request.schemaHash, answers };
  f.setSchema([{ ...questions[0], question: "Changed" }]);
  await assert.rejects(f.pending.respond(input), /changed/);
  f.setOpen([]);
  assert.deepEqual(await f.pending.respond({ ...input, schemaHash: current(f).schemaHash }), {
    status: "resolved",
  });
  await assert.rejects(f.pending.respond({ ...input, key: "forged" }));
  f.store.set("connection", { environmentId: "other", credentialId: "other" });
  await assert.rejects(f.pending.respond(input), /assignment/);
  assert.equal(f.pending.view().length, 0);
  assert.equal(f.calls.filter((c) => c.name === "t3_pending_request_respond").length, 0);
});
test("a failed question list does not invent a card for every tracked thread", async (t) => {
  const f = fixture(t);
  f.failList(true);
  await f.pending.refresh();
  assert.equal(f.pending.view().length, 0);
});
test("read/list failures retain unverified questions; failed answer and retry preserve exact payload", async (t) => {
  const f = fixture(t);
  await f.pending.refresh();
  const request = current(f);
  f.failRead(true);
  await f.pending.refresh();
  assert.equal(f.pending.view()[0].questions.length, 3);
  assert.equal(f.pending.view()[0].status, "unverified");
  f.failRead(false);
  f.failList(true);
  await f.pending.refresh();
  assert.equal(f.pending.view()[0].status, "unverified");
  f.failList(false);
  const input = { key: request.key, schemaHash: request.schemaHash, answers };
  f.setFailure("Interrupted");
  await assert.rejects(f.pending.respond(input), /Interrupted/);
  assert.equal(f.store.get(`pending-input-attempt:${request.key}`)?.status, "unconfirmed");
  f.setFailure(null);
  await assert.rejects(f.pending.respond(input), /earlier answer is not confirmed/);
  assert.equal(f.calls.filter((call) => call.name === "t3_pending_request_respond").length, 1);
  f.setOpen([]);
  assert.equal((await f.pending.respond(input)).status, "resolved");
});
test("answer delivery does not wait for an unrelated thread poll", async (t) => {
  const f = fixture(t);
  await f.pending.refresh();
  f.store.put("work", { ...f.store.all("work")[0], status: "running" });
  const request = current(f);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<{ requestIds: string[] }>();
  const original = f.t3.call.bind(f.t3);
  t.mock.method(f.t3, "call", async (name: string, input: Record<string, unknown>) => {
    if (name === "t3_pending_request_list" && input.threadId === "conversation") {
      entered.resolve();
      return release.promise;
    }
    return original(name as never, input as never);
  });
  const polling = f.pending.refresh();
  await entered.promise;
  let answered = false;
  const response = f.pending
    .respond({ key: request.key, schemaHash: request.schemaHash, answers })
    .then((result) => {
      answered = true;
      return result;
    });
  await new Promise((resolve) => setImmediate(resolve));
  try {
    assert.equal(
      answered,
      true,
      "unrelated background polling must not delay native answer acknowledgement",
    );
    assert.equal(f.calls.filter((call) => call.name === "t3_pending_request_respond").length, 1);
  } finally {
    release.resolve({ requestIds: [] });
    await polling;
    await response;
  }
});

for (const outcome of ["answered", "unconfirmed"] as const) {
  test(`a stale poll cannot overwrite an ${outcome} answer`, async (t) => {
    const f = fixture(t);
    await f.pending.refresh();
    const request = current(f);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const original = f.t3.call.bind(f.t3);
    let held = false;
    t.mock.method(f.t3, "call", async (name: string, input: Record<string, unknown>) => {
      if (name === "t3_pending_request_read" && !held) {
        held = true;
        entered.resolve();
        await release.promise;
      }
      return original(name as never, input as never);
    });
    const polling = f.pending.refresh();
    await entered.promise;
    if (outcome === "unconfirmed") f.setFailure("Lost acknowledgement");
    const response = f.pending.respond({
      key: request.key,
      schemaHash: request.schemaHash,
      answers,
    });
    const settled = response.catch(() => null);
    await new Promise((resolve) => setImmediate(resolve));
    const expected = outcome === "answered" ? "answered" : "unverified";
    try {
      assert.equal(
        f.store.get("pending-input-records")?.find((row) => row.key === request.key)?.status,
        expected,
      );
    } finally {
      release.resolve();
      await polling;
      await settled;
    }
    const record = f.store.get("pending-input-records")?.find((row) => row.key === request.key);
    assert.equal(record?.status, expected);
    if (outcome === "unconfirmed") assert.match(record?.error ?? "", /Answer not confirmed/);
    assert.equal(f.calls.filter((call) => call.name === "t3_pending_request_respond").length, 1);
  });
}

test("concurrent retries send once and reject different answers while acknowledgement is pending", async (t) => {
  const f = fixture(t);
  await f.pending.refresh();
  const request = current(f);
  const input = { key: request.key, schemaHash: request.schemaHash, answers };
  let release: (() => void) | undefined;
  f.setBeforeRespond(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const first = f.pending.respond(input);
  const retry = f.pending.respond(input);
  assert.strictEqual(first, retry);
  assert.throws(
    () => f.pending.respond({ ...input, answers: { ...answers, text: "different" } }),
    /earlier answer/,
  );
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  release();
  await first;
  assert.equal(f.calls.filter((c) => c.name === "t3_pending_request_respond").length, 1);
});
test("connection changes during verification and project mismatches cannot forward a stale answer", async (t) => {
  for (const mode of ["connection", "project"]) {
    const f = fixture(t);
    await f.pending.refresh();
    const request = current(f);
    assert.ok(mode === "connection" || mode === "project");
    f.changeVerification(mode);
    await assert.rejects(
      f.pending.respond({ key: request.key, schemaHash: request.schemaHash, answers }),
    );
    assert.equal(f.calls.filter((c) => c.name === "t3_pending_request_respond").length, 0);
  }
});

test("nullable native question metadata is retained and invalid metadata cannot become answerable", async (t) => {
  const f = fixture(t);
  const nullable: InputQuestion = {
    id: "nullable",
    header: "Choice",
    question: "Choose",
    options: [{ label: "Choice", value: null, description: null }],
    multiSelect: null,
    required: null,
    allowCustomAnswer: null,
    initialAnswer: null,
  };
  f.setSchema([nullable]);
  await f.pending.refresh();
  assert.deepEqual(current(f).questions, [nullable]);
  assert.deepEqual(structuredClone(validateAnswers([nullable], { nullable: "Choice" })), {
    nullable: "Choice",
  });
  for (const invalid of [
    { ...nullable, required: "yes" },
    { ...nullable, initialAnswer: 42 },
    { ...nullable, options: [{ label: "Choice", description: 42 }] },
  ]) {
    f.setSchema([invalid]);
    await f.pending.refresh();
    assert.equal(f.pending.view()[0].status, "unverified");
    await assert.rejects(
      f.pending.respond({
        key: current(f).key,
        schemaHash: current(f).schemaHash,
        answers: { nullable: "Choice" },
      }),
      /could not be verified/,
    );
  }
  assert.equal(f.calls.filter((call) => call.name === "t3_pending_request_respond").length, 0);
});

test("idle pending-input targets are cached and assignments and connection changes invalidate them", (t) => {
  const { store, pending } = fixture(t);
  const reads = t.mock.method(store, "all");
  const initial = pending.targets();
  assert.ok(initial.some((target) => target.threadId === "worker"));
  const count = reads.mock.callCount();
  assert.equal(pending.targets(), initial);
  assert.equal(reads.mock.callCount(), count);
  store.set("workers:work", []);
  assert.ok(!pending.targets().some((target) => target.threadId === "worker"));
  store.set("connection", { environmentId: "other", credentialId: "other" });
  assert.deepEqual(pending.targets(), []);
});
