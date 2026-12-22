import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { StateFeed, StateProjector } from "../src/state-feed.ts";

test("live work updates reuse unchanged records and invalidate their saved dependencies", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-feed-cache-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  for (const id of ["old", "active"])
    store.put("work", {
      id,
      project_id: "__workspace__",
      coordinator_id: "coordinator",
      request: id,
      prompt: "",
      status: "running",
      activity: "[]",
      created_at: id,
      updated_at: id,
    });
  const projector = new StateProjector({ store } as never);
  const read = () =>
    projector.read(["work"]).work as { id: string; source: unknown; result: string | null }[];
  const before = read();
  const row = store.all("work", "id=?", "active")[0];
  store.put("work", { ...row, result: "new result" });
  const after = read();
  assert.equal(
    after.find((row) => row.id === "old"),
    before.find((row) => row.id === "old"),
  );
  assert.equal(after.find((row) => row.id === "active")?.result, "new result");
  store.set("work-source:old", { backend: "tot-t3", threadId: "thread" });
  assert.deepEqual(read().find((row) => row.id === "old")?.source, {
    backend: "tot-t3",
    threadId: "thread",
  });
  store.set("chat-cursor:unused", 100);
  const stable = read();
  assert.ok(
    stable.every((row, index) => row === read()[index]),
    "cursor bookkeeping does not rebuild historical records",
  );
});

test("the latest unread reply uses the same completed message as paginated history", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-reply-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const projector = new StateProjector({ store } as never);
  for (const [index, id] of ["canonical", "work:result", "streaming", "user"].entries())
    store.put("messages", { id, role: id === "user" ? "user" : "assistant", text: "hello",
      work_id: "work", project_id: "__workspace__", created_at: String(index) });
  store.set("message-source:canonical", { itemId: "item" });
  store.set("message-source:streaming", { streaming: true });
  assert.equal(projector.latestAssistantReplyId(), "canonical");
  const latest = projector.messages(2);
  assert.deepEqual(latest.messages.map(m => m.id), ["streaming", "user"]);
  assert.deepEqual(projector.messages(2, latest.cursor).messages.map(m => m.id), ["canonical"]);
});

test("Main Tot history carries the exact user run without reordering overlapping replies", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-history-order-"));
  const store = new Store(directory);
  const projector = new StateProjector({ store } as never);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const rows = [
    { id: "older-request", role: "user", work_id: "older-request", text: "Check an example." },
    { id: "newer-request", role: "user", work_id: "newer-request", text: "Thanks." },
    { id: "newer-reply", role: "assistant", work_id: "newer-request", text: "You’re welcome." },
    { id: "older-reply", role: "assistant", work_id: "older-request", text: "Here’s the example." },
    { id: "unbound-user", role: "user", work_id: "older-request", text: "A separate message." },
  ];
  rows.forEach((row, index) => store.put("messages", {
    ...row,
    project_id: "__workspace__",
    created_at: `2026-12-01T12:00:0${index === 3 ? 1 : index}.000Z`,
  }));
  for (const prefix of ["older", "newer"]) {
    store.set(`work-source:${prefix}-request`, {
      backend: "tot-t3", sessionId: "session", epoch: "epoch", environmentId: "environment",
      threadId: "main", messageId: `${prefix}-request`, runId: `${prefix}-run`,
    });
    store.set(`message-source:${prefix}-reply`, {
      backend: "tot-t3", sessionId: "session", environmentId: "environment",
      threadId: "main", messageId: `${prefix}-reply`, runId: `${prefix}-run`, streaming: false,
    });
  }
  const latest = projector.messages(3);
  const earlier = projector.messages(3, latest.cursor);
  assert.deepEqual([...earlier.messages, ...latest.messages].map((row) => [row.id, row.run_id]), [
    ["older-request", "older-run"],
    ["newer-request", "newer-run"],
    ["older-reply", "older-run"],
    ["newer-reply", "newer-run"],
    ["unbound-user", null],
  ]);
});

test("the latest reply is read once per store change", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-feed-reply-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const projector = new StateProjector({ store } as never);
  const reply = (id: string, created_at: string) =>
    store.put("messages", { id, role: "assistant", project_id: "__workspace__", created_at, text: id });
  assert.equal(projector.latestAssistantReplyId(), null);
  reply("first", "2026-12-08T10:00:00.000Z");
  assert.equal(projector.latestAssistantReplyId(), "first");
  const reads = store.readRevision;
  assert.equal(projector.latestAssistantReplyId(), "first");
  assert.equal(store.readRevision, reads);
  reply("second", "2026-12-08T10:01:00.000Z");
  assert.equal(projector.latestAssistantReplyId(), "second");
  store.set("message-source:second", { streaming: true });
  assert.equal(projector.latestAssistantReplyId(), "first");
});

test("each message page matches individual reads after metadata changes and rollback", t => {
  const directory = mkdtempSync(join(tmpdir(), "tot-page-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const projector = new StateProjector({ store } as never);
  const messages = [
    { id: "question", role: "user", created_at: "1" },
    { id: "answer", role: "assistant", created_at: "2" },
  ].map(row => ({ ...row, text: "test", work_id: "work", project_id: "__workspace__" }));
  for (const row of messages) store.put("messages", row);
  const check = () => {
    const page = projector.messages();
    const expected = store.all("messages").map(row => projector.message(row));
    assert.deepEqual(page.messages.map(({ position: _position, ...row }) => row), expected);
  };
  check();
  store.set("message-reply:answer", "question");
  store.set("message-artifacts:answer", ["shown"]);
  store.set("artifacts:work", [{ id: "hidden" }, { id: "shown" }]);
  store.set("message-thread-images:answer", { images: [{ id: "image", name: "test.png" }] });
  store.set("send-intent:work", { phase: "queued" });
  check();
  assert.throws(() => store.transaction(() => {
    store.set("message-source:answer", { runId: "run", streaming: true });
    store.set("message-reply:answer", null);
    check();
    throw new Error("roll back");
  }), /roll back/);
  check();
});

test("queue setting updates invalidate every cached work record, not only the first row in the batch", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-feed-queue-cache-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  for (const [id, at] of [
    ["first", "2026-06-01T10:00:01Z"],
    ["second", "2026-06-01T10:00:02Z"],
    ["third", "2026-06-01T10:00:03Z"],
  ]) {
    store.put("work", {
      id,
      project_id: "__workspace__",
      coordinator_id: "coordinator",
      request: id,
      prompt: "",
      status: "completed",
      activity: "[]",
      created_at: at,
      updated_at: at,
    });
  }
  store.set("queue", [{ workId: "second", summary: "initial" }]);
  const projector = new StateProjector({ store } as never);
  const readOutcome = (id: string) =>
    (projector.read(["work"]).work as { id: string; outcome: { summary: string } | null }[]).find(
      (row) => row.id === id,
    )?.outcome;

  assert.deepEqual(readOutcome("second"), { workId: "second", summary: "initial" });
  store.set("queue", [{ workId: "second", summary: "updated" }]);
  assert.deepEqual(readOutcome("second"), { workId: "second", summary: "updated" });
  store.set("queue", []);
  assert.equal(readOutcome("second"), null);
});

test("worker provider details publish when only route acceptance and discovery change", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-feed-worker-provider-"));
  const store = new Store(directory);
  store.put("work", {
    id: "assignment",
    project_id: "__workspace__",
    coordinator_id: "coordinator",
    request: "verify a worker",
    prompt: "",
    status: "running",
    activity: "[]",
    created_at: "2026-12-17T00:00:00Z",
    updated_at: "2026-12-17T00:00:00Z",
  });
  store.set("workers:assignment", [{ threadId: "worker", status: "running" }]);
  const projector = new StateProjector({ store } as never);
  const readWork = () => projector.read(["work"]);
  const frames: string[][] = [];
  const feed = new StateFeed(
    {
      store,
      read: (topics: string[] = ["work"]) => (topics.includes("work") ? readWork() : {}),
    } as never,
    ({ topics }) => frames.push(topics),
  );
  t.after(() => {
    feed.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  type Work = { id: string; workers: { providerName?: string; model?: string }[] };
  const initialRevision = feed.rev;
  const routeKey = "project-route:assignment:dispatch";
  store.set(routeKey, {
    phase: "accepted",
    accepted: {
      threadId: "worker",
      modelSelection: { instanceId: "provider-one", model: "model-one" },
    },
  });
  assert.equal((readWork().work as Work[])[0]?.workers[0]?.model, "model-one");
  const afterRoute = feed.delta(initialRevision).work as { upsert: Work[] };
  assert.deepEqual(frames, [["work"]]);
  assert.equal(afterRoute?.upsert[0]?.workers[0]?.providerName, "Configured provider");

  const routeRevision = feed.rev;
  store.set("discovery", {
    projects: [],
    providers: [
      {
        providerInstanceId: "provider-one",
        driverKind: "codex",
        displayName: "Provider one",
        models: [{ id: "model-one", label: "Model one" }],
      },
    ],
  });
  const afterDiscovery = feed.delta(routeRevision).work as { upsert: Work[] };
  assert.deepEqual(frames, [["work"], ["work"]]);
  assert.equal(afterDiscovery?.upsert[0]?.workers[0]?.providerName, "Provider one");
  assert.equal(afterDiscovery?.upsert[0]?.workers[0]?.model, "Model one");

  store.set(routeKey, { ...store.get<Record<string, unknown>>(routeKey), observedAt: "later" });
  feed.flush();
  assert.deepEqual(frames, [["work"], ["work"]]);
});

test("legacy live previews are ordered and filtered only on the latest message page", t => {
  const directory = mkdtempSync(join(tmpdir(), "tot-page-live-preview-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const projector = new StateProjector({ store } as never);
  const at = (n: number) => `2026-12-16T12:00:0${n}.000Z`;
  const saveMessage = (id: string, created_at: string, work_id?: string) =>
    store.put("messages", {
      id, work_id, role: "assistant", text: id, project_id: "__workspace__", created_at,
    });
  saveMessage("old", at(0));
  saveMessage("canonical", at(1), "answered");
  saveMessage("duplicate:result", at(2));
  saveMessage("latest", at(2));
  for (const [id, status] of [
    ["preview", "running"],
    ["answered", "running"],
    ["duplicate", "running"],
    ["terminal", "completed"],
  ]) {
    store.put("work", {
      id, status, project_id: "__workspace__", request: id, prompt: "",
      coordinator_id: "coordinator", created_at: at(0), updated_at: at(0),
    });
  }
  const read = () => {
    const revisions = [store.readRevision, store.taskReadRevision];
    const page = projector.messages(3);
    assert.deepEqual([store.readRevision, store.taskReadRevision], revisions);
    assert.equal(page.hasOlder, true);
    assert.deepEqual(projector.messages(3, page.cursor).messages.map(row => row.id), ["old"]);
    return page;
  };
  const reads = t.mock.method(store, "all");
  const workScans = () => reads.mock.calls.filter(call => call.arguments[0] === "work").length;
  const initial = read();
  assert.equal(workScans(), 0, "skip reading work rows when the preview index has no match");
  assert.deepEqual(initial.messages.map(row => row.id), ["canonical", "duplicate:result", "latest"]);

  assert.throws(() => store.transaction(() => {
    for (const id of ["preview", "answered", "duplicate", "terminal", "orphan"])
      store.set(`live-response:${id}`, { text: id, createdAt: at(1) });
    const page = read();
    assert.equal(page.cursor, initial.cursor);
    assert.deepEqual(page.messages.map(row => row.id), [
      "canonical", "preview:result", "duplicate:result", "latest",
    ]);
    assert.equal(page.messages[1]?.position, null);
    assert.equal(page.messages[1]?.streaming, true);
    throw new Error("roll back previews");
  }), /roll back previews/);
  assert.equal(workScans(), 1, "the saved preview still uses the original work filtering");
  assert.deepEqual(read(), initial);
  assert.equal(workScans(), 1, "rollback removed the last preview");
});

test("history seeks across equal timestamps without losing or repeating a message", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-message-seek-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const projector = new StateProjector({ store } as never);
  for (let i = 0; i < 11; i++)
    store.put("messages", { id: String(i), role: "user", text: String(i),
      project_id: "__workspace__", created_at: String(Math.floor(i / 4)) });
  let page = projector.messages(3);
  const ids = page.messages.map(m => m.id);
  while (page.cursor && ids.length < 11) {
    page = projector.messages(3, page.cursor);
    ids.unshift(...page.messages.map(m => m.id));
  }
  assert.deepEqual(ids, Array.from({ length: 11 }, (_, i) => String(i)));
});

test("Main groups only confirmed project exchanges for the originating request", t => {
  const directory = mkdtempSync(join(tmpdir(), "tot-exchange-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const projector = new StateProjector({ store } as never);
  store.put("messages", { id: "question", role: "user", text: "Check both", work_id: "work", project_id: "__workspace__", created_at: "1" });
  store.set("work-source:work", { backend: "tot-t3", environmentId: "env" });
  for (const name of ["Atlas", "Beacon", "Private"]) {
    const threadId = "tot-project-bot:" + name;
    store.set("act-as-delivered:project-bot:work:project-bot-" + name + (name === "Atlas" ? ":" + "a".repeat(64) : ""), {
      ...(name === "Atlas" ? { personaId: "project-bot-Atlas" } : {}),
      persona: name, threadId, messageId: name, request: "Check " + name,
    });
    if (name !== "Private") store.set("tot-handoff-sender:env:" + threadId + ":" + name, true);
    store.set("act-as-result:" + name, { delivered: name !== "Beacon", text: "Done" });
  }
  store.set("act-as-delivered:persona-handoff:work:odds", {
    persona: "Odds", threadId: "tot-persona:one", messageId: "odds-input", request: "Any results?",
  });
  store.set("tot-handoff-sender:env:tot-persona:one:odds-input", true);
  store.set("act-as-result:odds-input", { delivered: true, text: "Verified" });
  assert.deepEqual(projector.messages().messages[0]?.projectHandoffs, [
    { id: "project-bot-Atlas", name: "Atlas", threadId: "tot-project-bot:Atlas", request: "Check Atlas", reply: "Done" },
    { id: "project-bot-Beacon", name: "Beacon", threadId: "tot-project-bot:Beacon", request: "Check Beacon" },
    { id: "odds", name: "Odds", threadId: "tot-persona:one", request: "Any results?", reply: "Verified" },
  ]);
  store.set("persona-tot-delivery:persona-message-result", "result");
  store.set("persona-tot-message:result", { phase: "sent", sourceWorkId: "work",
    projectResults: [{ personaId: "odds" }, { personaId: "project-bot-Atlas" }, { personaId: "project-bot-Private" }] });
  for (const id of ["2", "3"]) store.put("messages", { id, role: "assistant", text: "Verified",
    work_id: "persona-message-result", project_id: "__workspace__", created_at: id });
  const replies = projector.messages(2).messages;
  assert.deepEqual(replies[0]?.projectHandoffs?.map(bot => bot.name), ["Atlas", "Odds"]);
  assert.equal(replies[1]?.projectHandoffs, undefined);
});

test("the latest message page follows edits, rollback, and page size", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-message-window-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const projector = new StateProjector({ store } as never);
  const put = (id: string, text: string) => store.put("messages", {
    id, text, role: "assistant", project_id: "__workspace__", created_at: id,
  });
  put("1", "older");
  put("2", "newer");
  const latest = projector.messages(1);
  assert.equal(projector.messages(1), latest);
  assert.equal(projector.messages(2).messages.length, 2);
  assert.equal(projector.messages(1, latest.cursor).messages[0]?.text, "older");
  assert.throws(() => store.transaction(() => {
    put("2", "temporary");
    assert.equal(projector.messages(1).messages[0]?.text, "temporary");
    throw new Error("rollback");
  }), /rollback/);
  assert.equal(projector.messages(1).messages[0]?.text, "newer");
  store.set("message-final:2", { eventAt: "later" } as never);
  assert.equal(projector.messages(1).messages[0]?.response_event_at, "later");
});

test("Main keeps the confirmed handoff instead of narration, including across history pages", t => {
  const directory = mkdtempSync(join(tmpdir(), "tot-quiet-handoff-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const projector = new StateProjector({ store } as never);
  const threadId = "tot-project-bot:taylor";
  store.set("work-source:ask", { backend: "tot-t3", environmentId: "env" });
  store.set("act-as-delivered:project-bot:ask:taylor", { persona: "taylor-0001", threadId, messageId: "send" });
  const put = (id: string, text: string) => store.put("messages", {
    id: "tot-chat-message:" + id, role: id === "1" ? "user" : "assistant", text,
    work_id: "ask", project_id: "__workspace__", created_at: id,
  });
  put("1", "Create three icons");
  put("2", "I’ll have the Taylor project review the current icon and public assets, then create three logo directions.");
  put("3", "I’ve asked the Taylor project to create three icon directions. The current approved icon will stay in place while you review the options.");
  assert.equal(projector.messages().messages.length, 3);
  store.set("tot-handoff-sender:env:" + threadId + ":send", true);
  assert.equal(projector.latestAssistantReplyId(), null);
  assert.equal(projector.messages(1).messages[0]?.projectHandoffs?.[0]?.name, "taylor-0001");
  put("4", "I’ve asked the Taylor project to review it. Which version should we use?");
  put("5", "I’ve asked the Taylor project to check, but access is blocked.");
  put("6", "I’ve asked the Taylor project to review it. Three icons are ready.");
  put("7", "I’ve messaged Taylor.");
  store.set("message-artifacts:tot-chat-message:7", ["icon"]);
  assert.deepEqual(projector.messages().messages.map(row => row.created_at), ["1", "4", "5", "6", "7"]);
});
