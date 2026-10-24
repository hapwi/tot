import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-nested-store-"));
  const store = new Store(directory);
  const notified: string[] = [];
  store.subscribe((_table, key) => notified.push(key!));
  t.after(() => { store.close(); rmSync(directory, { recursive: true }); });
  return { store, notified };
}

test("nested writes notify only after their outer transaction commits", (t) => {
  const { store, notified } = fixture(t);
  store.transaction(() => {
    store.set("outer", true);
    store.transaction(() => store.set("inner", true));
    assert.equal(store.get("inner"), true);
    assert.deepEqual(notified, []);
  });
  assert.deepEqual(notified, ["outer", "inner"]);
});

test("a caught nested rollback preserves outer writes and discards inner notifications", (t) => {
  const { store, notified } = fixture(t);
  store.transaction(() => {
    store.set("outer", true);
    assert.throws(() => store.transaction(() => {
      store.set("inner", true);
      throw Error("inner failed");
    }), /inner failed/);
    assert.equal(store.get("inner"), null);
    store.set("after", true);
  });
  assert.equal(store.get("outer"), true);
  assert.deepEqual(notified, ["outer", "after"]);
});

test("an outer rollback also rolls back released nested writes", (t) => {
  const { store, notified } = fixture(t);
  assert.throws(() => store.transaction(() => {
    store.set("outer", true);
    store.transaction(() => store.set("inner", true));
    throw Error("outer failed");
  }), /outer failed/);
  assert.equal(store.get("outer"), null);
  assert.equal(store.get("inner"), null);
  assert.deepEqual(notified, []);
});
