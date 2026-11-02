import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, symlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { archiveCleanupHandoffs } from "../backend/apps/server/src/cleanupHandoffs.ts";

for (const variant of [
  "handoff",
  "extra-file",
  "symlink",
  "invalid-json",
  "unknown-json",
] as const) {
  test(`cleanup archives only bounded handoff metadata (${variant})`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "tot-cleanup-metadata-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const cwd = join(root, "checkout"),
      archive = join(root, "retained");
    await mkdir(join(cwd, ".tot", "handoffs"), { recursive: true });
    const file = join(cwd, ".tot", "handoffs", "result.json");
    const bytes = JSON.stringify({ kind: "handoff-ready", summary: "Unique evidence", checks: [] });
    await writeFile(
      file,
      variant === "invalid-json" ? "{" : variant === "unknown-json" ? "{}" : bytes,
    );
    if (variant === "extra-file") await writeFile(join(cwd, ".tot", "unique.txt"), "keep");
    if (variant === "symlink") {
      await rm(file);
      await writeFile(join(root, "outside.json"), bytes);
      await symlink(join(root, "outside.json"), file);
    }
    assert.equal(await archiveCleanupHandoffs(cwd, archive), variant === "handoff");
    assert.equal(
      await readFile(file, "utf8"),
      variant === "invalid-json" ? "{" : variant === "unknown-json" ? "{}" : bytes,
    );
    if (variant === "handoff") {
      assert.equal(await archiveCleanupHandoffs(cwd, archive), true);
      const directory = join(archive, (await readdir(archive))[0]);
      const saved = (await readdir(directory)).find((name) => !name.endsWith(".manifest.json"))!;
      assert.equal(await readFile(join(directory, saved), "utf8"), bytes);
      await writeFile(join(directory, saved), "corrupt archive");
      assert.equal(await archiveCleanupHandoffs(cwd, archive), false);
    }
  });
}
