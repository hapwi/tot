import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  hasCommittedHistory,
  independentWriterBase,
  automaticWriterBase,
  canIsolateProject,
  existingWorktreeBinding,
} from "../src/chat/project-history.ts";

test("only a repository with a commit can host worktrees", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tot-project-history-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(await hasCommittedHistory(root), false);
  assert.equal(await automaticWriterBase(root), null);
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

test("dirty local projects isolate Git edits while shared checkout checks protect local source", async (t) => {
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
  assert.equal(await canIsolateProject(root, { type: "worktree", baseRef: "HEAD" }), true);
  const localHead = git("rev-parse", "HEAD").toString().trim();
  assert.deepEqual(await automaticWriterBase(root), { baseRef: localHead, offline: false });
  assert.deepEqual(await automaticWriterBase(root, false), { baseRef: "HEAD", offline: false });
  git("branch", "existing-pr");
  assert.equal(await canIsolateProject(root, { type: "worktree", baseRef: "existing-pr" }), true);
  git("remote", "add", "origin", root);
  assert.equal(await canIsolateProject(root, { type: "worktree", baseRef: "existing-pr", startFromOrigin: true }), true);
  await assert.rejects(
    canIsolateProject(root, { type: "worktree", baseRef: "missing-pr", startFromOrigin: true }),
    /could not be verified on origin/,
  );
});

test("an existing worktree binding is verified against the project's own worktrees", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "tot-existing-binding-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "project"),
    other = join(base, "other"),
    linked = join(base, "linked"),
    detached = join(base, "detached");
  for (const repo of [root, other]) {
    execFileSync("git", ["init", "-q", repo]);
    execFileSync("git", [
      "-C",
      repo,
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
  }
  execFileSync("git", ["-C", root, "worktree", "add", "-q", "-b", "tot-work-review", linked]);
  execFileSync("git", ["-C", root, "worktree", "add", "-q", "--detach", detached]);

  assert.equal(await existingWorktreeBinding(root, { type: "root" }), null);
  assert.equal(await existingWorktreeBinding(root, undefined), null);
  assert.deepEqual(
    await existingWorktreeBinding(root, { type: "existing_worktree", worktreePath: linked }),
    { type: "existing_worktree", worktreePath: realpathSync(linked), branch: "tot-work-review" },
  );
  await assert.rejects(
    existingWorktreeBinding(root, { type: "existing_worktree", worktreePath: other }),
    /one of this project's git worktrees/,
  );
  await assert.rejects(
    existingWorktreeBinding(root, { type: "existing_worktree", worktreePath: detached }),
    /no branch checked out/,
  );
  await assert.rejects(
    existingWorktreeBinding(root, { type: "existing_worktree", worktreePath: "relative" }),
    /absolute worktreePath/,
  );
  rmSync(linked, { recursive: true });
  await assert.rejects(
    existingWorktreeBinding(root, { kind: "existing", path: linked }),
    /no longer available/,
  );
  execFileSync("git", ["init", "-q", linked]);
  await assert.rejects(
    existingWorktreeBinding(root, { kind: "existing", path: linked }),
    /project's git worktrees/,
  );
});

test("independent writers follow the remote default without switching the main checkout", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tot-default-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=Test",
    "-c", "user.email=test@example.invalid", ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "app"), "initial");
  git("add", "app");
  git("commit", "-qm", "first");
  const initial = git("rev-parse", "HEAD");
  git("clone", "--bare", ".", "remote.git");
  git("remote", "add", "origin", join(root, "remote.git"));
  git("fetch", "origin");
  git("remote", "set-head", "origin", "main");
  git("commit", "--allow-empty", "-qm", "second");
  const tip = git("rev-parse", "HEAD");
  git("push", join(root, "remote.git"), "main");
  git("checkout", "-qb", "feature", initial);
  writeFileSync(join(root, "app"), "staged");
  git("add", "app");
  writeFileSync(join(root, "app"), "unstaged");
  writeFileSync(join(root, "notes"), "untracked");
  const before = git("status", "--porcelain");
  assert.equal(await canIsolateProject(root), false);
  assert.deepEqual(await automaticWriterBase(root), { baseRef: tip, offline: false });
  assert.equal(git("status", "--porcelain"), before);
  assert.equal(git("show", ":app"), "staged");
  git("remote", "set-url", "origin", join(root, "offline"));
  assert.deepEqual(await automaticWriterBase(root), { baseRef: tip, offline: true });
  git("remote", "remove", "origin");
  assert.deepEqual(await independentWriterBase(root), { baseRef: tip, offline: false });
  assert.equal(git("rev-parse", "HEAD"), initial);
});
