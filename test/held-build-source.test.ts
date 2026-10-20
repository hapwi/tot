import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  heldBuildSourceSha256,
  parseHeldBuildSource,
  recordHeldBuildSource,
  verifyHeldBuildSource,
} from "../src/shared/held-build-source.ts";

const changes = " M README.md\n?? public/push-worker.js\n?? src/theme-init.js";
async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "tot-held-build-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await Promise.all([mkdir(join(root, "src")), mkdir(join(root, "public"))]);
  await Promise.all([
    writeFile(join(root, "README.md"), "held documentation"),
    writeFile(join(root, "src/theme-init.js"), "retained theme asset"),
    writeFile(join(root, "public/push-worker.js"), "retained worker asset"),
  ]);
  return root;
}

test("held source requires exact approval and the same current files and Git changes", async (t) => {
  const root = await fixture(t);
  const source = await recordHeldBuildSource(root, changes);
  assert.ok(source);
  const approval = heldBuildSourceSha256(source);
  assert.deepEqual(parseHeldBuildSource(source), source);
  assert.equal(await verifyHeldBuildSource(root, source, undefined, changes), false);
  assert.equal(await verifyHeldBuildSource(root, source, "0".repeat(64), changes), false);
  assert.equal(await verifyHeldBuildSource(root, source, approval, changes), true);
  assert.equal(
    await verifyHeldBuildSource(root, source, approval, `${changes}\n M src/server.ts`),
    false,
  );
  await writeFile(join(root, "README.md"), "changed after build");
  assert.equal(await verifyHeldBuildSource(root, source, approval, changes), false);
  await writeFile(join(root, "README.md"), "held documentation");
  await writeFile(join(root, "public/push-worker.js"), "changed runtime asset");
  assert.equal(await verifyHeldBuildSource(root, source, approval, changes), false);
});

test("maintained, staged, escaped or unrecognized paths cannot become held-source exceptions", async (t) => {
  const root = await fixture(t);
  for (const status of [
    "",
    "M  README.md",
    " M src/server.ts",
    "?? arbitrary.ts",
    "?? ../README.md",
  ])
    assert.equal(await recordHeldBuildSource(root, status), null);
  assert.throws(
    () =>
      parseHeldBuildSource({
        changes: " M src/server.ts",
        files: { "src/server.ts": "a".repeat(64) },
      }),
    /Only the held README/,
  );
  assert.throws(
    () => parseHeldBuildSource({ changes: " M README.md", files: { "README.md": "invalid" } }),
    /fingerprint/,
  );
  const source = await recordHeldBuildSource(root, " M README.md");
  assert.ok(source);
  const approval = heldBuildSourceSha256(source);
  await rm(join(root, "README.md"));
  await assert.rejects(verifyHeldBuildSource(root, source, approval, " M README.md"), /ENOENT/);
});
