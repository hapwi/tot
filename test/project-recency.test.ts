import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ownedShellProjectActivity, pinnedProjects, rememberProjectActivity, savedProjectActivity, setProjectPinned, sortProjectChannels } from "../src/project-recency.ts";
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

test("the owned Tot shell records real project work without relying on external agent inventory", () => {
  const blank = (id: string, projectId: string, parent: string | null = null) => ({
    id, projectId, deletedAt: null, latestRunId: null as string | null, activeRunId: null,
    lineage: { parentThreadId: parent, relationshipToParent: parent ? "subagent" : null },
    latestVisibleMessage: null,
    updatedAt: "2026-12-04T01:00:00Z", // Pure shell metadata is not work evidence.
  });
  const owners = new Map([["bot-a", "a"], ["bot-b", "b"], ["bot-empty", "empty"]]);
  const observed = ownedShellProjectActivity("tot-host", [
    { ...blank("bot-a", "a"), latestUserAuthoredMessageAt: "2026-12-02T01:00:00Z" },
    { ...blank("agent", "a", "bot-a"), latestRunId: "run",
      latestRunCompletedAt: "2026-12-02T02:00:00Z" },
    { ...blank("bot-b", "b"), latestRunId: "run",
      latestRunRequestedAt: "2026-12-02T03:00:00Z" },
    { ...blank("foreign-worker", "b", "bot-a"), latestRunId: "foreign",
      latestRunCompletedAt: "2026-12-03T02:00:00Z" },
    { ...blank("unowned", "a"), latestRunId: "foreign",
      latestRunCompletedAt: "2026-12-03T02:00:00Z" },
    blank("bot-empty", "empty"),
  ], new Set(["a", "b", "empty"]), (thread) => owners.get(thread));
  assert.deepEqual(observed, { environmentId: "tot-host", latestByProject: {
    a: "2026-12-02T02:00:00Z", b: "2026-12-02T03:00:00Z",
  } });
});

test("message recency ignores visits and run-only events and moves projects on actual messages", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-project-message-recency-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const host = "tot-host";
  const projects = ["a", "b", "c"].map((id) => ({ id, projectId: id, name: id }));
  const registered = new Set(projects.map((p) => p.id));
  const observed = (threads: Parameters<typeof ownedShellProjectActivity>[1]) =>
    rememberProjectActivity(store, ownedShellProjectActivity(host, threads, registered, (id) => id, true), true);
  const order = () => sortProjectChannels([...projects], savedProjectActivity(store, host, true),
    pinnedProjects(store, host)).map((p) => p.id);
  const shell = (id: string) => ({
    id, projectId: id, deletedAt: null, latestRunId: "run", activeRunId: null,
    lineage: { parentThreadId: null, relationshipToParent: null },
    latestVisibleMessage: null, latestRunCompletedAt: "2026-12-18T12:00:00Z",
  });
  setProjectPinned(store, host, "a", true);
  setProjectPinned(store, host, "b", true);
  // Legacy recency mixed in navigation writes and cannot be migrated as message evidence.
  rememberProjectActivity(store, { environmentId: host, latestByProject: { b: "2026-12-18T14:00:00Z" } });
  assert.deepEqual(order(), ["a", "b", "c"]);
  assert.equal(observed([shell("b"), shell("c")]).changed, false);
  assert.deepEqual(order(), ["a", "b", "c"]);
  assert.equal(observed([{ ...shell("b"), latestUserAuthoredMessageAt: "2026-12-18T12:05:00Z" }]).changed, true);
  assert.deepEqual(order(), ["b", "a", "c"]);
  assert.equal(observed([{ ...shell("a"), latestVisibleMessage: { role: "assistant", updatedAt: "2026-12-18T12:06:00Z" } }]).changed, true);
  assert.deepEqual(order(), ["a", "b", "c"]);
  assert.equal(observed([{ ...shell("b"), latestVisibleMessage: { role: "system", updatedAt: "2026-12-18T12:08:00Z" } }]).changed, false);
  assert.equal(observed([{ ...shell("a"), latestUserAuthoredMessageAt: "2026-12-18T12:04:00Z" }]).changed, false);
  assert.deepEqual(order(), ["a", "b", "c"]);
});
