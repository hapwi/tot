import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pinnedProjects, rememberProjectActivity, savedProjectActivity, setProjectPinned, sortProjectChannels } from "../src/project-recency.ts";
import { Store } from "../src/store.ts";

test("visits and worker updates share a persistent order scoped to their host", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-project-recency-"));
  let store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const projects = ["C", "B", "A"].map((id) => ({ id, projectId: id, name: id }));
  const order = () => sortProjectChannels([...projects], savedProjectActivity(store, "host")).map((p) => p.name);
  const record = (latestByProject: Record<string, string>, environmentId = "host") =>
    rememberProjectActivity(store, { environmentId, latestByProject });
  assert.deepEqual(order(), ["A", "B", "C"]);
  record({ C: "2026-12-01T10:00:00Z" });
  record({ B: "2026-12-01T11:00:00Z" });
  assert.deepEqual(order(), ["B", "C", "A"]);
  assert.equal(record({ B: "2026-12-01T09:00:00Z", A: "invalid" }).changed, false);
  record({ C: "2026-12-01T12:00:00Z" });
  record({ A: "2026-12-01T13:00:00Z" }, "other-host");
  store.close();
  store = new Store(dir);
  assert.deepEqual(order(), ["C", "B", "A"]);
});

test("project pins survive reopening, preserve recency and stay scoped to their host", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-project-pins-"));
  let store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const projects = ["a", "b", "c"].map((id) => ({ id, projectId: id, name: id }));
  const recent = { a: "2026-12-01", b: "2026-12-02", c: "2026-12-03" };
  const order = (host: string) =>
    sortProjectChannels([...projects], recent, pinnedProjects(store, host)).map((p) => p.id);
  assert.equal(setProjectPinned(store, "host", "b", true), true);
  assert.equal(setProjectPinned(store, "host", "a", true), true);
  assert.equal(setProjectPinned(store, "host", "a", true), false);
  store.close();
  store = new Store(dir);
  assert.deepEqual(order("host"), ["b", "a", "c"]);
  assert.deepEqual(order("other"), ["c", "b", "a"]);
  assert.equal(setProjectPinned(store, "host", "a", false), true);
  assert.equal(setProjectPinned(store, "host", "a", false), false);
  assert.deepEqual(order("host"), ["b", "c", "a"]);
});
