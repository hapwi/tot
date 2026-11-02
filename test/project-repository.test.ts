import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ensureProjectRepository } from "../src/chat/project-repository.ts";

const git = (root: string, ...args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();

test("a new project folder gets a main branch and a commit worktrees can branch from", async (t) => {
  const parent = mkdtempSync(join(tmpdir(), "tot-project-repo-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const fresh = join(parent, "fresh");
  assert.equal(await ensureProjectRepository(fresh), "initialized");
  assert.equal(git(fresh, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  git(fresh, "worktree", "add", "-b", "tot-work-test", join(parent, "wt"), "HEAD");

  const existingFiles = join(parent, "files");
  await ensureProjectRepository(join(existingFiles));
  writeFileSync(join(existingFiles, "later.txt"), "x");
  assert.equal(await ensureProjectRepository(existingFiles), "existing");
  assert.equal(git(existingFiles, "status", "--porcelain"), "?? later.txt");
});

test("an unversioned folder with files is committed as the initial snapshot", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tot-project-repo-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "README.md"), "hello");
  assert.equal(await ensureProjectRepository(root), "initialized");
  assert.equal(git(root, "ls-files"), "README.md");
});

test("a repository initialized without commits gets its first commit", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tot-project-repo-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init");
  assert.equal(await ensureProjectRepository(root), "initialized");
  git(root, "rev-parse", "--verify", "HEAD");
});
