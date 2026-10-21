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
    reads.mock.calls.find((call) => call.arguments[0] === "work")?.result.map((row) => row.id),
    ["active", "missing"],
  );
  assert.deepEqual(
    reads.mock.calls.find((call) => call.arguments[0] === "messages")?.result.map((row) => row.id),
    ["unsent"],
  );
});
