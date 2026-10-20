import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-store-primary-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, store };
}
test("work writes use the declared primary key independent of field order and retain omitted optional data", (t) => {
  const { directory, store } = fixture(t);
  const changes: [string, string | undefined][] = [];
  store.subscribe((table, key) => changes.push([table, key]));
  const required = {
    project_id: "project",
    coordinator_id: "coordinator",
    request: "Keep the accepted work",
    prompt: "",
    created_at: "2026-10-20T00:00:00Z",
    updated_at: "2026-10-20T00:00:00Z",
  };
  const row = { message_id: "same-message", status: "running", ...required, id: "same-work" };
  store.put("work", row);
  store.put("work", row);
  store.put("work", {
    status: "completed",
    ...required,
    id: "same-work",
    updated_at: "2026-10-20T00:01:00Z",
  });
  assert.deepEqual(changes, [
    ["work", "same-work"],
    ["work", "same-work"],
  ]);
  const reopened = new Store(directory);
  try {
    assert.equal(reopened.all("work").length, 1);
    assert.equal(reopened.all("work")[0].status, "completed");
    assert.equal(reopened.all("work")[0].message_id, "same-message");
    assert.equal(reopened.all("work")[0].request, "Keep the accepted work");
  } finally {
    reopened.close();
  }
});
test("knowledge writes use project identity and preserve details absent from an update", (t) => {
  const { store } = fixture(t);
  store.put("knowledge", {
    text: "Original notes",
    details: '{"source":"retained"}',
    updated_at: "2026-10-20T00:00:00Z",
    project_id: "same-project",
  });
  store.put("knowledge", {
    updated_at: "2026-10-20T00:01:00Z",
    text: "Updated notes",
    project_id: "same-project",
  });
  assert.equal(store.all("knowledge").length, 1);
  assert.equal(store.all("knowledge")[0].text, "Updated notes");
  assert.equal(store.all("knowledge")[0].details, '{"source":"retained"}');
});
