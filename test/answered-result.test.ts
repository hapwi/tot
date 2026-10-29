import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { acknowledgeAnsweredInChat, acknowledgeAnsweredResult } from "../src/task-reports.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-answered-")),
    store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const key = "worker-report:finished" as const;
  store.set("worker-wake:finished", { key: "worker-wake:finished", workId: "task", phase: "pending" } as never);
  store.set(key, {
    key: "worker-wake:finished",
    event: { workId: "task", update: { kind: "completed" } },
    phase: "pending",
  } as never);
  return { store, key };
}

test("Tot's chat answer settles a finished run's report so it is not re-sent", (t) => {
  const { store, key } = fixture(t);
  assert.equal(acknowledgeAnsweredResult(store, key, "I found the cause."), true);
  const report = store.get(key)!;
  assert.equal(report.phase, "dismissed");
  assert.equal(report.summary, "I found the cause.");
  assert.equal(report.acknowledgement?.kind, "answered-result");
  assert.equal((store.get("worker-wake:finished" as never) as unknown as { phase: string }).phase, "delivered");
  assert.equal(acknowledgeAnsweredResult(store, key, "again"), false, "settles once");
});

test("a report is settled from chat only when the relay recorded Tot's answer for it", (t) => {
  const { store, key } = fixture(t);
  assert.equal(acknowledgeAnsweredInChat(store, key), false);
  assert.equal(store.get(key)!.phase, "pending");
  store.set(`chat-background-visible:${JSON.stringify(["session", "epoch", key])}` as never, key as never);
  assert.equal(acknowledgeAnsweredInChat(store, key), true);
  assert.equal(store.get(key)!.phase, "dismissed");
});
