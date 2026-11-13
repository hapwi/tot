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

for (const variant of [
  "recognized",
  "unknown-root",
  "unknown-cache",
  "symlink-cache",
  "invalid-handoff",
] as const) {
  test(`cleanup preserves nested evidence and verified Vite caches (${variant})`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "tot-cleanup-artifacts-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const cwd = join(root, "checkout"),
      archive = join(root, "archive");
    const handoffs = join(cwd, ".tot", "handoffs", "worker-activity");
    const deps = join(cwd, ".tot", "worker-activity-vite", "deps");
    await mkdir(handoffs, { recursive: true });
    await mkdir(deps, { recursive: true });
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1]);
    await writeFile(join(handoffs, "screen.png"), png);
    await writeFile(
      join(handoffs, "handoff.json"),
      JSON.stringify(
        variant === "invalid-handoff" ? {} : { kind: "handoff-ready", summary: "Screenshots" },
      ),
    );
    await writeFile(
      join(deps, "_metadata.json"),
      JSON.stringify({
        hash: "ab12",
        configHash: "ab12",
        lockfileHash: "ab12",
        browserHash: "ab12",
        optimized: { lib: { file: "@scope_lib.js" } },
        chunks: {},
      }),
    );
    await writeFile(join(deps, "@scope_lib.js"), "generated dependency");
    if (variant === "unknown-root") await writeFile(join(cwd, ".tot", "secret.txt"), "retain");
    if (variant === "unknown-cache") await writeFile(join(deps, "secret.txt"), "retain");
    if (variant === "symlink-cache") {
      await rm(join(deps, "@scope_lib.js"));
      await writeFile(join(root, "outside.js"), "retain");
      await symlink(join(root, "outside.js"), join(deps, "@scope_lib.js"));
    }
    assert.equal(await archiveCleanupHandoffs(cwd, archive), variant === "recognized");
    assert.deepEqual(await readFile(join(handoffs, "screen.png")), png);
    if (variant === "recognized") {
      assert.equal(await archiveCleanupHandoffs(cwd, archive), true);
      const directory = join(archive, (await readdir(archive))[0]);
      const names = await readdir(directory);
      const manifest = JSON.parse(
        await readFile(
          join(
            directory,
            names.find((name) => name.endsWith(".manifest.json"))!,
          ),
          "utf8",
        ),
      );
      const image = manifest.files.find((file: { name: string }) =>
        file.name.endsWith("screen.png"),
      );
      assert.deepEqual(await readFile(join(directory, `${image.digest}.json`)), png);
      const cache = manifest.files.find((file: { name: string }) =>
        file.name.endsWith("@scope_lib.js"),
      );
      assert.equal(
        await readFile(join(directory, `${cache.digest}.json`), "utf8"),
        "generated dependency",
      );
    }
  });
}
