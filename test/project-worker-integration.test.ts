import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyLocalWorkerCommit } from "../src/chat/project-worker-integration.ts";

test("integrates both worker commits without replacing local edits or a newer checkout", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "tot-worker-integration-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "project");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const file = (cwd: string, content: string) => writeFileSync(join(cwd, "shared.txt"), content);
  const record = (cwd: string, message: string) => {
    git(cwd, "add", "shared.txt");
    git(cwd, "commit", "-m", message);
    return git(cwd, "rev-parse", "HEAD");
  };
  git(temp, "init", "-b", "main", root);
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.com");
  git(root, "config", "commit.gpgsign", "false");
  file(root, "base\n");
  const base = record(root, "Base");
  const [a, b, worker] = ["a", "b", "integration"].map((branch) => {
    const cwd = join(temp, branch);
    git(root, "worktree", "add", "-b", branch, cwd, base);
    return cwd;
  });
  file(a, "A\n");
  const first = record(a, "First worker");
  file(b, "B\n");
  const second = record(b, "Second worker");
  git(worker, "merge", "--ff-only", first);
  assert.throws(() => git(worker, "merge", "--no-commit", second));
  file(worker, "A\nB\n");
  const workerCommit = record(worker, "Keep both changes");
  for (const parent of [first, second]) git(worker, "merge-base", "--is-ancestor", parent, workerCommit);
  const input = { root, worker, expectedBranch: "refs/heads/main", expectedHead: base, workerCommit };
  const apply = () => applyLocalWorkerCommit(input, () => {});
  await assert.rejects(applyLocalWorkerCommit({ ...input, expectedHead: first }, () => {}), /advanced/);
  writeFileSync(join(root, "draft.txt"), "Keep this draft");
  await assert.rejects(apply(), /local edits/);
  assert.equal(readFileSync(join(root, "draft.txt"), "utf8"), "Keep this draft");
  assert.equal(git(root, "rev-parse", "HEAD"), base);
  unlinkSync(join(root, "draft.txt"));
  await assert.rejects(applyLocalWorkerCommit(input, () => { throw new Error("Request stopped"); }), /Request stopped/);
  assert.equal(git(root, "rev-parse", "HEAD"), base);
  assert.equal((await apply()).status, "applied");
  assert.equal(git(root, "rev-parse", "HEAD"), workerCommit);
  assert.equal(readFileSync(join(root, "shared.txt"), "utf8"), "A\nB\n");
  assert.equal((await apply()).status, "already-applied");
});
