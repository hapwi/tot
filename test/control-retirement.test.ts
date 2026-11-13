import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { retireUnsentControls } from "../src/control-retirement.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-control-retirement-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const control = (id: string, updatedAt: string, fields = {}) =>
    store.put("work", {
      id,
      project_id: "p",
      coordinator_id: "tot-t3:main",
      request: "",
      prompt: "",
      status: "queued",
      thread_id: "main",
      run_id: null,
      error: null,
      created_at: updatedAt,
      updated_at: updatedAt,
      ...fields,
    });
  return { store, control };
}

const now = Date.parse("2026-11-12T12:00:00Z");
const old = "2026-11-12T09:00:00.000Z";

test("unsent controls nothing can still send are retired with a reason", (t) => {
  const { store, control } = fixture(t);
  control("control-abandoned", old);
  control("request-control-abandoned", old);
  assert.equal(retireUnsentControls(store, now), 2);
  for (const id of ["control-abandoned", "request-control-abandoned"]) {
    const row = store.all("work", "id=?", id)[0];
    assert.equal(row.status, "cancelled");
    assert.match(row.result ?? "", /^Retired: .*never sent/);
  }
  assert.equal(retireUnsentControls(store, now), 0, "a second pass changes nothing");
});

test("recent, sent, still-wanted and ordinary rows are left alone", (t) => {
  const { store, control } = fixture(t);
  control("control-recent", "2026-11-12T11:30:00.000Z");
  control("control-sent", old);
  store.set(
    "provider-input:control-sent" as never,
    { id: "control-sent", phase: "accepted" } as never,
  );
  control("control-retrying", old);
  store.set("worker-control:control-retrying", {
    workId: "task",
    eventKey: "worker-wake:a",
  } as never);
  store.set(
    "worker-wake:a" as never,
    { key: "worker-wake:a", phase: "pending", event: { key: "worker-wake:a" } } as never,
  );
  control("control-started", old, { run_id: "run" });
  control("user-request", old);
  assert.equal(retireUnsentControls(store, now), 0);
  for (const id of [
    "control-recent",
    "control-sent",
    "control-retrying",
    "control-started",
    "user-request",
  ])
    assert.equal(store.all("work", "id=?", id)[0].status, "queued", id);
});
