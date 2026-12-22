import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { totChatApplicationInstructions } from "../backend/packages/provider-core/src/server/runtimeInstructions.ts";

test("only project workers get preferences for executable Blood tools on the host PATH", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-tools-"));
  const original = process.env.PATH;
  t.after(() => {
    if (original === undefined) delete process.env.PATH;
    else process.env.PATH = original;
    rmSync(dir, { recursive: true, force: true });
  });
  const prompt = (thread = "thread:worker") => totChatApplicationInstructions(dir, thread);
  process.env.PATH = ".";
  assert.doesNotMatch(prompt(), /bgrep|Stage transformations/);
  writeFileSync(join(dir, process.platform === "win32" ? "bgrep.exe" : "bgrep"), "", { mode: 0o755 });
  if (process.platform !== "win32") writeFileSync(join(dir, "bjq"), "", { mode: 0o644 });
  process.env.PATH = [".", dir].join(delimiter);
  assert.match(prompt(), /bgrep for text search and selecting files for edits/);
  assert.match(prompt(), /Batch compatible inputs in one invocation/);
  assert.match(prompt(), /For authorized writes, verify targets/);
  assert.match(prompt(), /validate success and output before replacing originals/);
  assert.match(prompt("thread:delegated-task:child"), /bgrep for text search/);
  assert.doesNotMatch(prompt(), /bjq|bfd|bawk|bdu/);
  assert.doesNotMatch(prompt("tot-project-bot:lead"), /bgrep/);
});
