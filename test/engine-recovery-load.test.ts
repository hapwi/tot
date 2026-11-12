import { T3 } from "../src/t3.ts";
import { Coordinators } from "../src/chat/coordinators.ts";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { Engine } from "../src/engine.ts";

test("background recovery stays with its owner and never enters legacy worker recovery", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-background-recovery-"));
  const store = new Store(directory);
  const worker = new T3(store);
  const native = new ProviderCoordinator(store, worker, directory, "http://127.0.0.1:4317", () => {});
  const chat = new T3ChatCoordinator(store, worker, directory, "http://127.0.0.1:4317", () => {});
  chat.backgroundCoordinator = new T3ChatCoordinator(store, worker, directory, "http://127.0.0.1:4317", () => {}, true);
  const provider = new Coordinators(store, native, chat);
  t.after(() => {
    provider.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("coordinator-backend", "tot-t3");
  for (let i = 0; i < 44; i++) {
    const id = `control-${i}`;
    store.put("work", {
      id, project_id: "p", coordinator_id: "tot-t3:background", request: "", prompt: "",
      status: "recovering", thread_id: "background", run_id: null,
      error: "A Tot-owned conversation source cannot route through the project-worker T3 client.",
      created_at: "2026-10-25", updated_at: "2026-10-25",
    });
    store.set(`work-source:${id}`, { backend: "tot-t3", lane: "background", sessionId: "background", epoch: "epoch" });
    assert.equal(provider.owns(store.all("work", "id=?", id)[0]), true);
    assert.equal(provider.owner(id), chat.backgroundCoordinator);
  }
  const foreground = t.mock.method(chat, "recover", () => {});
  const background = t.mock.method(chat.backgroundCoordinator, "recover", () => {});
  const engine = new Engine(store, worker);
  engine.provider = provider;
  const legacy = t.mock.method(engine, "watch", () => {});
  const revision = store.readRevision;
  for (let i = 0; i < 3; i++) engine.recover();
  assert.equal(foreground.mock.callCount(), 3);
  assert.equal(background.mock.callCount(), 3);
  assert.equal(legacy.mock.callCount(), 0);
  assert.equal(store.readRevision, revision, "recovery does not overwrite background receipts or task states");
});

test("right after a restart, background work waits for its coordinator instead of being stranded", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-background-restart-"));
  const store = new Store(directory);
  const worker = new T3(store);
  const native = new ProviderCoordinator(store, worker, directory, "http://127.0.0.1:4317", () => {});
  // The background coordinator attaches only after its asynchronous setup; recovery can run first.
  const chat = new T3ChatCoordinator(store, worker, directory, "http://127.0.0.1:4317", () => {});
  const provider = new Coordinators(store, native, chat);
  t.after(() => {
    provider.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("coordinator-backend", "tot-t3");
  store.put("work", {
    id: "control-in-flight", project_id: "p", coordinator_id: "tot-t3:background", request: "", prompt: "",
    status: "queued", thread_id: "background", run_id: null, error: null,
    created_at: "2026-11-11", updated_at: "2026-11-11",
  });
  store.set("work-source:control-in-flight", { backend: "tot-t3", lane: "background", sessionId: "background", epoch: "epoch" });
  assert.equal(provider.owns(store.all("work", "id=?", "control-in-flight")[0]), false, "not attached yet");
  t.mock.method(chat, "recover", () => {});
  const engine = new Engine(store, worker);
  engine.provider = provider;
  const calls = t.mock.method(worker, "call", async () => assert.fail("Tot's own work reached the project-worker route"));
  engine.recover();
  engine.watch("control-in-flight");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.mock.callCount(), 0);
  const row = store.all("work", "id=?", "control-in-flight")[0];
  assert.deepEqual([row.status, row.error], ["queued", null], "the row stays for its own coordinator");
});

test("dispatch ordering avoids materializing historical prompts and preserves serialization", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-dispatch-order-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  for (const [id, coordinator, status, run] of [
    ["unrelated", "other", "running", "other-run"],
    ["first", "main", "queued", null],
    ["second", "main", "queued", null],
  ]) store.put("work", {
    id: id!, coordinator_id: coordinator!, status: status!, run_id: run, project_id: "p",
    request: "Work", prompt: "large historical context".repeat(1000),
    created_at: "2026-10-25", updated_at: "2026-10-25",
  });
  const first = store.all("work", "id=?", "first")[0];
  const second = store.all("work", "id=?", "second")[0];
  const engine = new Engine(store, new T3(store));
  t.mock.method(store, "all", () => { throw new Error("Dispatch must not load full history rows"); });
  assert.equal(engine.canDispatch(first), true);
  assert.equal(engine.canDispatch(second), false);
  assert.equal(await engine.yieldForConversation(second), false);
  store.put("work", { ...first, status: "waiting_for_workers", run_id: "accepted-run" });
  assert.equal(engine.canDispatch(second), true);
  assert.equal(await engine.yieldForConversation(second), true);
  store.put("work", { ...first, status: "running", run_id: "accepted-run" });
  assert.equal(engine.canDispatch(second), false);
  assert.equal(await engine.yieldForConversation(second), true, "an accepted conversation turn can be steered");
  store.set("queue", [{ workId: second.id, dependsOn: ["prerequisite"], status: "queued" }]);
  assert.equal(engine.canDispatch(second), false);
  assert.equal(await engine.yieldForConversation(second), false, "dependency gates remain binding");
});

test("a recovery tick recovers provider-owned work once, not once per unfinished row", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-engine-recovery-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  for (let i = 0; i < 40; i++)
    store.put("work", {
      id: `w${i}`,
      project_id: "p",
      coordinator_id: "tot-t3:chat",
      request: "Fix it",
      prompt: "",
      status: "waiting_for_workers",
      thread_id: "main",
      run_id: `r${i}`,
      activity: "[]",
      created_at: `2026-10-20T00:00:${String(i).padStart(2, "0")}Z`,
      updated_at: "2026-10-20T00:00:00Z",
    });
  const worker = new T3(store);
  const engine = new Engine(store, worker);
  const native = new ProviderCoordinator(
    store,
    worker,
    directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  const chat = new T3ChatCoordinator(store, worker, directory, "http://127.0.0.1:4317", () => {});
  const provider = new Coordinators(store, native, chat);
  t.after(() => provider.close());
  let recovered = 0;
  t.mock.method(provider, "owns", (work: unknown) => Boolean(work));
  t.mock.method(provider, "recover", () => {
    recovered++;
  });
  engine.provider = provider;
  engine.recover();
  assert.equal(recovered, 1);
});

test("recovery reads only unfinished executions, missing terminal results and unsent guidance", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-engine-recovery-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  for (const [id, status, result] of [
    ["active", "running", ""],
    ["missing", "blocked", ""],
    ["settled", "completed", "Done"],
  ])
    store.put("work", {
      id,
      status,
      result,
      project_id: "p",
      coordinator_id: "legacy",
      request: "Fix it",
      prompt: "",
      created_at: "2026-10-21",
      updated_at: "2026-10-21",
    });
  for (const id of ["unsent", "sent", "ordinary"])
    store.put("messages", {
      id,
      work_id: "active",
      project_id: "p",
      role: "user",
      text: "Guidance",
      created_at: "2026-10-21",
    });
  store.set("guidance:unsent", { sent: false });
  store.set("guidance:sent", { sent: true });
  const engine = new Engine(store, new T3(store));
  const watch = t.mock.method(engine, "watch", () => {});
  const delivered: string[] = [];
  t.mock.method(engine, "deliverGuidance", async (id: string) => {
    delivered.push(id);
  });
  const reads = t.mock.method(store, "all");
  engine.recover();
  assert.deepEqual(
    watch.mock.calls.map((call) => call.arguments[0]),
    ["active", "missing"],
  );
  assert.deepEqual(delivered, ["active"]);
  assert.deepEqual(
    reads.mock.calls.find((call) => call.arguments[0] === "work")?.result?.map((row) => (row as any).id),
    ["active", "missing"],
  );
  assert.deepEqual(
    reads.mock.calls.find((call) => call.arguments[0] === "messages")?.result?.map((row) => (row as any).id),
    ["unsent"],
  );
});
