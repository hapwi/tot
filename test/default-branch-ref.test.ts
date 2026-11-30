import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { refreshDefaultTrackingRef } from "../backend/apps/server/src/vcs/DefaultBranchRef.ts";

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "tot-default-branch-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const remote = join(directory, "remote.git");
  const publisher = join(directory, "publisher");
  const workspace = join(directory, "workspace");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
  const commit = (cwd: string, text: string) => {
    writeFileSync(join(cwd, "shared.txt"), text);
    git(cwd, "add", "shared.txt");
    git(cwd, "commit", "-qm", text);
    return git(cwd, "rev-parse", "HEAD");
  };
  git(directory, "init", "--bare", "-b", "trunk", remote);
  git(directory, "clone", remote, publisher);
  const initial = commit(publisher, "initial");
  git(publisher, "push", "-u", "origin", "trunk");
  git(directory, "clone", remote, workspace);
  git(workspace, "switch", "-c", "feature");
  const advance = () => {
    const tip = commit(publisher, "new remote commit");
    git(publisher, "push", "origin", "trunk");
    return tip;
  };
  return { directory, remote, publisher, workspace, git, commit, initial, advance };
}

test("refresh advances only the remote-tracking ref while retaining the local default and all dirty files", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.workspace, "shared.txt"), "my local edit");
  f.git(f.workspace, "add", "shared.txt");
  writeFileSync(join(f.workspace, "draft.txt"), "my untracked draft");
  const before = f.git(f.workspace, "status", "--porcelain");
  const fetchHead = f.git(f.workspace, "rev-parse", "--git-path", "FETCH_HEAD");
  writeFileSync(join(f.workspace, fetchHead), "another Git operation's FETCH_HEAD");
  const tip = f.advance();
  assert.equal(await refreshDefaultTrackingRef(f.workspace), "behind");
  assert.equal(f.git(f.workspace, "rev-parse", "trunk"), f.initial);
  assert.equal(f.git(f.workspace, "rev-parse", "origin/trunk"), tip);
  assert.equal(f.git(f.workspace, "branch", "--show-current"), "feature");
  assert.equal(f.git(f.workspace, "rev-parse", "HEAD"), f.initial);
  assert.equal(f.git(f.workspace, "status", "--porcelain"), before);
  assert.equal(readFileSync(join(f.workspace, "shared.txt"), "utf8"), "my local edit");
  assert.equal(
    readFileSync(join(f.workspace, fetchHead), "utf8"),
    "another Git operation's FETCH_HEAD",
  );
  assert.equal(await refreshDefaultTrackingRef(f.workspace), "behind");
});

test("tracking refresh leaves the default branch untouched both while checked out and after release", async (t) => {
  const f = fixture(t);
  const checkout = join(f.directory, "default-worktree");
  f.git(f.workspace, "worktree", "add", checkout, "trunk");
  const tip = f.advance();
  assert.equal(await refreshDefaultTrackingRef(f.workspace), "behind");
  assert.equal(f.git(f.workspace, "rev-parse", "origin/trunk"), tip);
  assert.equal(f.git(checkout, "rev-parse", "HEAD"), f.initial);
  assert.equal(readFileSync(join(checkout, "shared.txt"), "utf8"), "initial");
  f.git(f.workspace, "worktree", "remove", checkout);
  assert.equal(await refreshDefaultTrackingRef(f.workspace), "behind");
  assert.equal(f.git(f.workspace, "rev-parse", "trunk"), f.initial);
});

test("a diverged local default and mismatched upstream are never rewritten", async (t) => {
  const f = fixture(t);
  f.git(f.workspace, "switch", "trunk");
  assert.equal(await refreshDefaultTrackingRef(f.workspace), "current");
  const unique = f.commit(f.workspace, "unique local work");
  assert.equal(await refreshDefaultTrackingRef(f.workspace), "ahead");
  f.git(f.workspace, "switch", "feature");
  const tip = f.advance();
  assert.equal(await refreshDefaultTrackingRef(f.workspace), "diverged");
  assert.equal(f.git(f.workspace, "rev-parse", "trunk"), unique);
  assert.equal(f.git(f.workspace, "rev-parse", "origin/trunk"), tip);
  f.git(f.workspace, "branch", "--unset-upstream", "trunk");
  assert.equal(await refreshDefaultTrackingRef(f.workspace), "unavailable");
  assert.equal(f.git(f.workspace, "rev-parse", "trunk"), unique);
});

test("an old origin/HEAD cannot override the remote's advertised default", async (t) => {
  const f = fixture(t);
  const tag = f.advance();
  f.git(f.publisher, "switch", "-c", "stable");
  f.git(f.publisher, "push", "-u", "origin", "stable");
  f.git(f.workspace, "fetch", "origin", "stable");
  f.git(f.workspace, "branch", "--track", "stable", "origin/stable");
  f.git(f.remote, "symbolic-ref", "HEAD", "refs/heads/stable");
  const tip = f.commit(f.publisher, "new stable");
  f.git(f.publisher, "push", "origin", "stable");
  assert.equal(await refreshDefaultTrackingRef(f.workspace), "behind");
  assert.equal(f.git(f.workspace, "rev-parse", "origin/stable"), tip);
  assert.equal(f.git(f.workspace, "rev-parse", "trunk"), f.initial);
  assert.notEqual(tag, tip);
});
