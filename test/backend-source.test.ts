import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backendSourceFiles, backendSourceHash } from "../scripts/backend-source.ts";

test("backend identity includes source paths and bytes while excluding installed dependencies and build outputs", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-backend-source-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = join(directory, "source.ts");
  writeFileSync(source, "first");
  const initial = backendSourceHash(directory);
  for (const output of ["node_modules", "dist", ".vite-plus"]) {
    mkdirSync(join(directory, output));
    writeFileSync(join(directory, output, "generated.js"), "generated");
  }
  assert.deepEqual(backendSourceFiles(directory), ["source.ts"]);
  assert.equal(backendSourceHash(directory), initial);
  writeFileSync(join(directory, "connect-source.json"), '{"identity":"receipt"}');
  assert.equal(backendSourceHash(directory), initial);
  writeFileSync(source, "second");
  const changed = backendSourceHash(directory);
  assert.notEqual(changed, initial);
  renameSync(source, join(directory, "renamed.ts"));
  assert.notEqual(backendSourceHash(directory), changed);
});
