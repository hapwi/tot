import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startPreviewServer } from "../foundry/processes.ts";

test("a preview that cannot start leaves no relay folder in the temp directory", async (t) => {
  if (process.platform !== "linux" || !existsSync("/usr/bin/bwrap")) return t.skip("Requires bubblewrap");
  const dir = mkdtempSync(join(tmpdir(), "foundry-relay-"));
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const app = join(dir, "app");
  writeFileSync(app, "not a folder");
  await assert.rejects(startPreviewServer(app, dir, "true", null, "check", "owner"), /ENOTDIR/);
  assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith("tot-relay-")), []);
});
