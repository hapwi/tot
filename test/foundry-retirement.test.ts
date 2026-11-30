import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runProjectWork } from "../foundry/actions.ts";
import { queuePreview } from "../foundry/preview.ts";
import { contributorKey, storedBoard, teamSummary, type WorkspaceActor } from "../foundry/workspace.ts";
import { Store } from "../src/store.ts";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "foundry-retirement-"));
  const root = join(dir, "source");
  const managedRoot = join(dir, "workspaces");
  mkdirSync(root);
  const store = new Store(join(dir, "state"));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let next = 0;
  async function workspace(seed: Record<string, unknown> = { paths: [] }) {
    const id = (++next).toString(16).padStart(64, "0");
    const checkout = join(managedRoot, id);
    mkdirSync(checkout, { recursive: true });
    const actor: WorkspaceActor = {
      checkout, managedRoot, root, projectId: "p", parentId: "tot-project-bot:p",
      originId: "request", environmentId: "env", threadId: "owner-" + id, runId: "run-" + id,
    };
    const call = (action: string, args: Record<string, unknown> = {}) =>
      runProjectWork(store, actor, { action, ...args });
    await call("open", seed);
    const board = () => teamSummary(store, actor.environmentId, checkout);
    const exact = () => ({ action: "close", retire: true, revision: board()!.revision,
      snapshot: board()!.head, evidence: "This workspace is no longer needed." });
    const retire = () => runProjectWork(store, actor, exact());
    const assign = () => call("assign", { id: "edit", title: "Edit note", brief: "Edit the note.", paths: ["note"] });
    const withdraw = () => call("withdraw", { id: "edit", revision: board()!.revision, evidence: "Cancelled." });
    const worker = (action: string, args: Record<string, unknown> = {}) => runProjectWork(store, {
      ...actor, parentId: actor.threadId, threadId: "thread:delegated-task:command%3Amcp%3Acred%3Adelegate-task%3A" +
        contributorKey(actor.threadId, checkout, "edit"),
    }, { action, id: "edit", ...args });
    return { actor, checkout, call, board, exact, retire, assign, withdraw, worker };
  }
  return { store, root, workspace };
}

test("exact owner close removes an empty managed board and directory and replays across clients", async (t) => {
  const f = fixture(t);
  const w = await f.workspace();
  const args = w.exact();
  await assert.rejects(runProjectWork(f.store, { ...w.actor, threadId: "other" }, args), /exact workspace owner/);
  await assert.rejects(w.call("close", { ...args, revision: 0 }), /team changed/i);
  await assert.rejects(w.call("close", { ...args, snapshot: "0".repeat(64) }), /team changed/i);
  assert.ok(w.board());
  assert.deepEqual(await w.retire(), { retirement: "removed" });
  assert.equal(w.board(), null);
  assert.equal(existsSync(w.checkout), false);
  const retry = new Store(f.store.directory);
  try {
    assert.deepEqual(await runProjectWork(retry, w.actor, args), { retirement: "removed" });
  } finally {
    retry.close();
  }
});

test("withdrawal of an untouched assignment yields a replayable final closeout", async (t) => {
  const w = await fixture(t).workspace();
  await w.assign();
  assert.match(Reflect.get(await w.retire(), "reason"), /active/);
  assert.equal(w.board()?.completed, undefined);
  await w.withdraw();
  const closing = { revision: w.board()!.revision, evidence: "No work was started." };
  const closure = await w.call("close", closing);
  const closeout = Reflect.get(closure, "closeout");
  assert.deepEqual(await w.call("close", closing), closure);
  assert.equal(w.board()?.completed?.outcome, "withdrawn");
  assert.deepEqual(await w.call("close", closeout), { retirement: "removed" });
  assert.equal(existsSync(w.checkout), false);
  assert.equal(w.board(), null);
});

test("close retains hidden files, dangling symlinks, replaced directories and imported edits", async (t) => {
  const f = fixture(t);
  const files = await f.workspace();
  writeFileSync(join(files.checkout, ".notes"), "user data");
  assert.match(Reflect.get(await files.retire(), "reason"), /entries/);
  assert.equal(readFileSync(join(files.checkout, ".notes"), "utf8"), "user data");
  const link = await f.workspace();
  symlinkSync("missing", join(link.checkout, ".link"));
  assert.match(Reflect.get(await link.retire(), "reason"), /entries/);
  const replaced = await f.workspace();
  renameSync(replaced.checkout, replaced.checkout + "-original");
  mkdirSync(replaced.checkout);
  assert.match(Reflect.get(await replaced.retire(), "reason"), /identity/);
  writeFileSync(join(f.root, "edited"), "uncommitted input");
  const imported = await f.workspace({ source: "working-tree", paths: ["edited"] });
  assert.match(Reflect.get(await imported.retire(), "reason"), /working-tree/);
  assert.equal(Reflect.get(await imported.call("inspect", { path: "edited" }), "text"), "uncommitted input");
  for (const w of [files, link, replaced, imported]) assert.ok(w.board());
});

test("close preserves withdrawn proposals, partial uploads and discussion", async (t) => {
  const f = fixture(t);
  for (const action of ["write", "chunk"]) {
    const w = await f.workspace();
    await w.assign();
    await w.worker(action, { path: "note", version: null,
      ...(action === "write" ? { text: "draft" } : { offset: 0, text: "YQ==", final: false }) });
    await w.withdraw();
    assert.match(Reflect.get(await w.retire(), "reason"), /upload or proposal/);
    const file = await w.call("read", { id: "edit", path: "note" });
    if (action === "write") assert.equal(Reflect.get(file, "text"), "draft");
    else assert.equal(Reflect.get(file, "upload").size, 1);
  }
  const discussion = await f.workspace();
  await discussion.call("discuss", { text: "Save this decision." });
  assert.match(Reflect.get(await discussion.retire(), "reason"), /discussion/);
  assert.equal(Reflect.get(await discussion.call("discussion"), "messages")[0].text, "Save this decision.");
});

test("close preserves snapshot history, both ends of a fork, and preview data", async (t) => {
  const f = fixture(t);
  const w = await f.workspace();
  await w.call("restore", { revision: w.board()!.revision, snapshot: w.board()!.head, evidence: "Retain history." });
  assert.match(Reflect.get(await w.retire(), "reason"), /history/);
  const source = await f.workspace();
  const fork = await f.workspace({ workspace: source.checkout });
  assert.match(Reflect.get(await fork.retire(), "reason"), /fork/);
  assert.match(Reflect.get(await source.retire(), "reason"), /refers/);
  const preview = await f.workspace();
  await preview.call("update-preview", { revision: preview.board()!.revision, previewVersion: 0, ids: [] });
  assert.match(Reflect.get(await preview.retire(), "reason"), /Preview/);
  assert.ok(Reflect.get(await preview.call("preview-status"), "preview").current);
});

test("integrated and finished work stays addressable through its original board", async (t) => {
  const w = await fixture(t).workspace();
  await w.assign();
  await w.worker("write", { path: "note", version: null, text: "reviewed" });
  await w.worker("handoff", { evidence: "Ready." });
  await w.call("integrate", { id: "edit", revision: w.board()!.revision });
  assert.match(Reflect.get(await w.retire(), "reason"), /integrated/);
  await w.call("finish", { revision: w.board()!.revision, evidence: "Reviewed." });
  assert.match(Reflect.get(await w.retire(), "reason"), /completed review/);
  assert.equal(Reflect.get(await w.call("inspect", { path: "note" }), "text"), "reviewed");
});

test("retirement recovers when the directory removal succeeds before a database rollback", async (t) => {
  const f = fixture(t);
  const w = await f.workspace();
  const args = w.exact();
  const interruption = t.mock.method(f.store, "delete", () => { throw new Error("interrupted commit"); });
  await assert.rejects(runProjectWork(f.store, w.actor, args), /interrupted commit/);
  interruption.mock.restore();
  assert.equal(existsSync(w.checkout), false);
  assert.ok(w.board());
  assert.deepEqual(await runProjectWork(f.store, w.actor, args), { retirement: "removed" });
  assert.equal(w.board(), null);

  const missing = await f.workspace();
  rmdirSync(missing.checkout); // Simulate an unrelated external removal.
  assert.match(Reflect.get(await missing.retire(), "reason"), /missing/);
  assert.ok(missing.board());
});

test("independent queue and publication records protect an otherwise disposable board", async (t) => {
  const f = fixture(t);
  const queued = await f.workspace();
  queuePreview(f.store, storedBoard(f.store, "env", queued.checkout), "pending", "run");
  assert.match(Reflect.get(await queued.retire(), "reason"), /queue/);
  const published = await f.workspace();
  const { environmentId, projectId, checkout, originId } = published.actor;
  const identity = createHash("sha256").update(JSON.stringify([environmentId, projectId, checkout, originId])).digest("hex");
  f.store.set("project-pr-group:" + identity + ":retained", {
    id: "retained", checks: [], preparations: [{ branch: "review" }], links: [],
  });
  assert.match(Reflect.get(await published.retire(), "reason"), /publication group/);
  assert.ok(published.board());
});
