import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { Connections } from "../src/connections.ts";
import { ProviderCoordinator } from "../src/provider/coordinator.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { Coordinators } from "../src/chat/coordinators.ts";
import type { InputReceipt } from "../src/shared/settings.ts";

test("report retry verification follows the input owner across coordinator backend changes", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-report-dispatch-"));
  const store = new Store(directory),
    roles = new Connections(store);
  const native = new ProviderCoordinator(
    store,
    roles.worker,
    directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  const chat = new T3ChatCoordinator(
    store,
    roles.worker,
    directory,
    "http://127.0.0.1:4317",
    () => {},
  );
  const coordinators = new Coordinators(store, native, chat);
  t.after(() => {
    native.close();
    chat.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const calls: { backend: string; input: InputReceipt }[] = [];
  t.mock.method(native, "canRetryReport", async (input: InputReceipt) => {
    calls.push({ backend: "native", input });
    return false;
  });
  t.mock.method(chat, "canRetryReport", async (input: InputReceipt) => {
    calls.push({ backend: "chat", input });
    return true;
  });
  const input: InputReceipt = {
    id: "same-receipt",
    workId: "report-control",
    sessionId: "original-session",
    kind: "notification",
    phase: "terminal",
    createdAt: "2026-10-20T00:00:00Z",
  };
  store.set("coordinator-backend", "tot-provider");
  store.set("work-source:report-control", { backend: "tot-t3", sessionId: "original-session" });
  assert.equal(await coordinators.canRetryReport(input), true);
  store.set("coordinator-backend", "tot-t3");
  store.set("work-source:report-control", {
    backend: "tot-provider",
    sessionId: "original-session",
  });
  assert.equal(await coordinators.canRetryReport(input), false);
  assert.deepEqual(
    calls.map((call) => call.backend),
    ["chat", "native"],
  );
  assert.ok(calls.every((call) => call.input === input));
});
