import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { refreshDefaultTrackingRef } from "../backend/apps/server/src/vcs/DefaultBranchRef.ts";
import { syncDefaultBranch } from "../src/default-branch-sync.ts";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tot-sync-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const remote = join(dir, "team");
  const root = join(dir, "primary");
  const git = (cwd: string, ...args: string[]) => execFileSync("git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
    { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  git(dir, "init", "-b", "trunk", remote);
  writeFileSync(join(remote, "app"), "original");
  git(remote, "add", "app");
  git(remote, "commit", "-m", "first");
  git(dir, "clone", remote, root);
  const before = git(root, "rev-parse", "HEAD");
  writeFileSync(join(remote, "app"), "merged");
  git(remote, "commit", "-am", "team change");
  return { root, before, git, dir, tip: git(remote, "rev-parse", "HEAD") };
}

const idle = async () => true;
test("a teammate's change syncs once after the primary checkout becomes idle", async t => {
  const { root, git, before, tip, dir } = fixture(t);
  assert.equal(await refreshDefaultTrackingRef(root), "behind");
  const other = join(dir, "worker");
  git(root, "worktree", "add", "-b", "feature", other);
  assert.equal((await syncDefaultBranch(other, idle)).status, "unmanaged");
  assert.equal((await syncDefaultBranch(root, async () => false)).status, "busy");
  assert.equal(git(root, "rev-parse", "HEAD"), before);
  assert.equal((await syncDefaultBranch(root, idle)).status, "updated");
  assert.equal(git(root, "rev-parse", "HEAD"), tip);
  assert.equal(git(root, "rev-parse", "origin/trunk"), tip);
  assert.equal(readFileSync(join(root, "app"), "utf8"), "merged");
  assert.equal(git(other, "rev-parse", "HEAD"), before);
  assert.equal((await syncDefaultBranch(root, idle)).status, "tracking-current");
});

test("preserves other branches, local edits, in-progress operations and divergent commits", async t => {
  const { root, git, before } = fixture(t);
  assert.equal(await refreshDefaultTrackingRef(root), "behind");
  git(root, "switch", "-c", "mine");
  git(root, "branch", "--set-upstream-to=origin/trunk");
  assert.equal((await syncDefaultBranch(root, idle)).status, "other-branch");
  git(root, "switch", "trunk");
  writeFileSync(join(root, ".git", "MERGE_HEAD"), before);
  assert.equal((await syncDefaultBranch(root, idle)).status, "git-operation");
  rmSync(join(root, ".git", "MERGE_HEAD"));
  writeFileSync(join(root, "notes"), "draft");
  assert.equal((await syncDefaultBranch(root, idle)).status, "local-edits");
  git(root, "add", "notes");
  assert.equal((await syncDefaultBranch(root, idle)).status, "local-edits");
  git(root, "commit", "-m", "mine");
  const local = git(root, "rev-parse", "HEAD");
  assert.equal((await syncDefaultBranch(root, idle)).status, "local-ahead-or-diverged");
  assert.equal(git(root, "rev-parse", "HEAD"), local);
});

test("a changed remote or a checkout switch during the idle check cancels the update", async t => {
  const { root, git, before, dir } = fixture(t);
  assert.equal(await refreshDefaultTrackingRef(root), "behind");
  const remote = join(dir, "team");
  git(remote, "commit", "--allow-empty", "-m", "another merge");
  assert.equal((await syncDefaultBranch(root, idle)).status, "remote-moved");
  assert.equal(await refreshDefaultTrackingRef(root), "behind");
  const result = await syncDefaultBranch(root, async () => {
    git(root, "switch", "-c", "other");
    git(root, "branch", "--set-upstream-to=origin/trunk");
    return true;
  });
  assert.equal(result.status, "checkout-changed");
  assert.equal(git(root, "rev-parse", "HEAD"), before);
  assert.equal(git(root, "rev-parse", "trunk"), before);
});
