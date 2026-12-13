import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneChatTemporaryCache } from "../src/chat/temporary-cache.ts";

test("only old isolated SSR hash caches expire", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-tmp-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const id of ["a", "b", "c", "d", "e"]) {
    const parent = join(root, id.repeat(21));
    const dir = join(parent, "ssr");
    await mkdir(dir, { recursive: true });
    const file = join(dir, "a".repeat(40));
    if (id === "b") await symlink(root, file);
    else {
      await writeFile(file, "cache");
      if (id !== "c") await utimes(file, 1, 1);
    }
    if (id === "d") await writeFile(join(dir, "Cookies"), "");
    if (id === "e") await writeFile(join(parent, "keep"), "");
    await utimes(dir, 1, 1);
    await utimes(parent, 1, 1);
  }
  assert.equal(await pruneChatTemporaryCache(root), 1);
  assert.deepEqual((await readdir(root)).sort(), ["b", "c", "d", "e"].map(id => id.repeat(21)));
  assert.equal(await pruneChatTemporaryCache(root), 0);
});
