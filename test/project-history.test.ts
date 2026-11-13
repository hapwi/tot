import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { hasCommittedHistory } from "../src/chat/project-history.ts";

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
