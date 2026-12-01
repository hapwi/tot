import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { managedWorkspaceRoot } from "../backend/packages/shared/src/totManagedWorkspace.ts";
import { holdDerivedCopy } from "../foundry/derived-copies.ts";
import { discardTarget, discardWorkspace } from "../foundry/discard.ts";
import { projectReview } from "../foundry/project-review.ts";
import { sharedProjectWork, storedBoard, type WorkspaceActor } from "../foundry/workspace.ts";
import { Store } from "../src/store.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
/** Allocated bytes, as `du` reports them, so the test proves disk space came back. */
const diskBytes = (path: string) => Number(execFileSync("du", ["-sB1", path], { encoding: "utf8" }).split("\t")[0]);

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "foundry-derived-"));
  const root = join(dir, "source"), remote = join(dir, "remote.git"), secretFile = join(dir, "secret");
  mkdirSync(root);
  writeFileSync(secretFile, "secret");
  git(root, "init", "-qb", "main");
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  writeFileSync(join(root, "base.txt"), "base\n");
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "assets", "large.bin"), Buffer.alloc(3 * 1024 * 1024, 7));
  writeFileSync(join(root, "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
  git(root, "add", ".");
  git(root, "commit", "-qm", "Base");
  git(root, "clone", "-q", "--bare", root, remote);
  git(root, "remote", "add", "origin", remote);
  git(root, "fetch", "-q", "origin");
  const store = new Store(join(dir, "store"));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const managedRoot = managedWorkspaceRoot(secretFile, "project");
  function workspace(id: string) {
    const checkout = join(managedRoot, id.repeat(64));
    mkdirSync(checkout, { recursive: true });
    const actor: WorkspaceActor = {
      environmentId: "environment", projectId: "project", originId: "origin-" + id,
      threadId: "owner-" + id, parentId: "tot-project-bot:project", runId: "run-" + id,
      root, checkout, managedRoot,
    };
    const board = () => storedBoard(store, actor.environmentId, checkout);
    const decide = (action: string, args: Record<string, unknown> = {}) =>
      sharedProjectWork(store, actor, { action, revision: board().revision, ...args });
    sharedProjectWork(store, actor, { action: "open", sourceCommit: git(root, "rev-parse", "HEAD") });
    const materialize = () => String(Reflect.get(decide("materialize"), "path"));
    const retire = () => decide("close", { retire: true, snapshot: board().head, evidence: "Done." });
    return { actor, checkout, board, decide, materialize, retire };
  }
  const advanceRemote = () => {
    const peer = join(dir, "peer");
    git(root, "clone", "-q", remote, peer);
    git(peer, "config", "user.name", "Fixture");
    git(peer, "config", "user.email", "fixture@example.invalid");
    writeFileSync(join(peer, "other.txt"), "independent\n");
    git(peer, "add", ".");
    git(peer, "commit", "-qm", "Advance");
    git(peer, "push", "-q", "origin", "main");
  };
  return { store, root, managedRoot, workspace, advanceRemote };
}

test("retirement reclaims exact review copies and their disk bytes", async (t) => {
  const f = fixture(t), w = f.workspace("a"), other = f.workspace("b");
  const copies = [w.materialize(), w.materialize()], foreign = other.materialize();
  const before = diskBytes(w.checkout);
  assert.ok(before > 6 * 1024 * 1024, "two 3 MiB copies are on disk");
  assert.deepEqual(w.retire(), { retirement: "removed" });
  assert.equal(existsSync(w.checkout), false);
  for (const copy of copies) assert.equal(existsSync(copy), false);
  assert.ok(existsSync(join(foreign, "assets", "large.bin")), "another workspace's copy is untouched");
  assert.equal(git(f.root, "status", "--porcelain"), "");
});

test("retirement keeps copies with changed bytes, extra entries or an active check", async (t) => {
  const f = fixture(t);
  const edited = f.workspace("a"), extra = f.workspace("b"), mode = f.workspace("c"), held = f.workspace("d");
  const editedCopy = edited.materialize();
  appendFileSync(join(editedCopy, "base.txt"), "local review note\n");
  const extraCopy = extra.materialize();
  mkdirSync(join(extraCopy, "dist"));
  writeFileSync(join(extraCopy, "dist", "out.js"), "built\n");
  const modeCopy = mode.materialize();
  execFileSync("chmod", ["644", join(modeCopy, "run.sh")]);
  const heldCopy = held.materialize();
  const release = holdDerivedCopy(heldCopy);
  for (const [work, copy, reason] of [
    [edited, editedCopy, /changes that are not saved/],
    [extra, extraCopy, /changes that are not saved/],
    [mode, modeCopy, /changes that are not saved/],
    [held, heldCopy, /check is still using/],
  ] as const) {
    const result = work.retire();
    assert.equal(Reflect.get(result, "retirement"), "retained");
    assert.match(Reflect.get(result, "reason"), reason);
    assert.ok(existsSync(join(copy, "assets", "large.bin")), "the copy stays at its original path");
    assert.deepEqual(readdirSync(work.checkout), [copy.split("/").at(-1)]);
  }
  assert.match(readFileSync(join(editedCopy, "base.txt"), "utf8"), /local review note/);
  release();
  assert.deepEqual(held.retire(), { retirement: "removed" });
});

test("explicit discard removes edited and untracked workspace files without following links", async (t) => {
  const f = fixture(t), w = f.workspace("a");
  const copy = w.materialize();
  appendFileSync(join(copy, "base.txt"), "unsaved change");
  writeFileSync(join(w.checkout, "notes"), "untracked");
  symlinkSync(f.root, join(w.checkout, "registered-project"));
  const release = holdDerivedCopy(copy);
  assert.equal(discardWorkspace(f.store, discardTarget(w.board()), f.root, f.managedRoot, () => {}).status, "retained");
  release();
  const result = discardWorkspace(f.store, discardTarget(w.board()), f.root, f.managedRoot, () => {});
  assert.deepEqual(result, { status: "deleted" });
  assert.equal(readFileSync(join(f.root, "base.txt"), "utf8"), "base\n");
  assert.equal(existsSync(copy), false);
  assert.equal(existsSync(w.checkout), false);
});

test("archiving merged work reclaims its copies but not a live worker's", async (t) => {
  const f = fixture(t), done = f.workspace("a"), live = f.workspace("b");
  const doneCopy = done.materialize(), liveCopy = live.materialize();
  const edited = done.materialize();
  writeFileSync(join(edited, "base.txt"), "changed\n");
  f.advanceRemote();
  const bot = done.actor.parentId!;
  const actor = { ...done.actor, threadId: bot, botThreads: [bot], managedRoot: f.managedRoot };
  const before = diskBytes(done.checkout);
  const result = await projectReview(f.store, actor,
    { action: "archive", snapshots: [done.board().head] }, () => {}, undefined, undefined,
    async () => (board) => board.owner === live.actor.threadId ? "A worker is still running." : null);
  assert.ok("results" in result && result.results);
  const [archived] = result.results;
  assert.equal(archived?.status, "archived");
  assert.deepEqual({ ...Reflect.get(archived!, "reclaimed"), bytes: undefined },
    { copies: 1, bytes: undefined, kept: 1 });
  const reclaimed = Reflect.get(archived!, "reclaimed").bytes as number;
  assert.equal(existsSync(doneCopy), false);
  assert.equal(readFileSync(join(edited, "base.txt"), "utf8"), "changed\n");
  assert.ok(reclaimed > 3 * 1024 * 1024);
  assert.ok(before - diskBytes(done.checkout) >= reclaimed * 0.9, "du agrees with the reported bytes");
  const again = await projectReview(f.store, actor,
    { action: "archive", snapshots: [live.board().head] }, () => {}, undefined, undefined,
    async () => (board) => board.owner === live.actor.threadId ? "A worker is still running." : null);
  assert.ok("results" in again && again.results?.[0]?.status === "retained");
  assert.ok(existsSync(join(liveCopy, "assets", "large.bin")));
});
