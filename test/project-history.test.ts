import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { hasCommittedHistory, canIsolateProject } from "../src/chat/project-history.ts";

test("only a repository with a commit can host worktrees", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tot-project-history-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(await hasCommittedHistory(root), false);
  execFileSync("git", ["-C", root, "init", "-q"]);
  assert.equal(await hasCommittedHistory(root), false);
  execFileSync("git", [
    "-C",
    root,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "x",
  ]);
  assert.equal(await hasCommittedHistory(root), true);
});

test("automatic isolation preserves local-only and uncommitted project source", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tot-local-project-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
  writeFileSync(join(root, "app.swift"), "existing local app");
  assert.equal(await canIsolateProject(root), false);
  git("init", "-q");
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "initial",
  );
  assert.equal(await canIsolateProject(root), false);
  git("add", "app.swift");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "app");
  assert.equal(git("remote").toString().trim(), "");
  assert.equal(await canIsolateProject(root), true); // No remote is needed.
  writeFileSync(join(root, "app.swift"), "updated local app");
  assert.equal(await canIsolateProject(root), false);
  git("add", "app.swift");
  assert.equal(await canIsolateProject(root), false); // Staged source also stays local.
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "update");
  writeFileSync(join(root, "keyboard.swift"), "untracked keyboard");
  assert.equal(await canIsolateProject(root), false);
});
