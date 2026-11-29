import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readProjectStatus } from "../src/project-status.ts";

test("local-work audits see dirty linked worktrees and compare the actual default ref", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-project-status-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const root = join(directory, "repo");
  const remote = join(directory, "remote.git");
  const linked = join(directory, "worker checkout");
  const stale = join(directory, "stale checkout");
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const repo = (...args: string[]) => git("-C", root, ...args);
  git("init", "-b", "main", root);
  git("init", "--bare", "-b", "main", remote);
  repo("config", "user.name", "Tot fixture");
  repo("config", "user.email", "fixture@example.test");
  writeFileSync(join(root, "source.txt"), "base");
  repo("add", "source.txt");
  repo("commit", "-m", "Initial checked work");
  const defaultCommit = repo("rev-parse", "HEAD");
  repo("remote", "add", "origin", remote);
  repo("push", "-u", "origin", "main");
  repo("switch", "-c", "feature");
  repo("commit", "--allow-empty", "-m", "Feature only");
  repo("worktree", "add", "-b", "worker", linked, "main");
  repo("worktree", "add", "--detach", stale, "main");
  writeFileSync(join(linked, "uncommitted.txt"), "keep this local");
  rmSync(stale, { force: true, recursive: true });

  const summary = await readProjectStatus(root, { includeWorktrees: true });
  assert.equal(summary.checkout?.clean, true);
  assert.equal(summary.checkout?.worktreeCount, 3);
  assert.ok("matchesRemote" in summary && summary.matchesRemote === false);
  assert.ok("localDefault" in summary);
  assert.deepEqual(summary.localDefault, { branch: "main", commit: defaultCommit, matchesRemote: true });
  assert.deepEqual(summary.worktrees?.map(({ path, clean }) => [path, clean]).sort(), [
    [root, true],
    [stale, null],
    [linked, false],
  ].sort());
  assert.equal(summary.worktreesNotInspected, 0);
  assert.equal(git("-C", linked, "status", "--porcelain"), "?? uncommitted.txt");

  const simple = await readProjectStatus(root, { localOnly: true });
  assert.ok(!("worktrees" in simple), "ordinary status does not inspect each checkout");
});
