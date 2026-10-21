import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, readlink, rm, symlink, writeFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { restoreSymlinks } from "../scripts/host-bundle.ts";

test("packaged host keeps the native runtime's relative dependency links", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "tot-desktop-links-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const source = join(home, "source");
  const output = join(home, "output");
  const runtime = join(source, "host/runtime/tot-chat");
  await mkdir(join(runtime, "node_modules/.pnpm/pkg/node_modules/pkg"), { recursive: true });
  await writeFile(join(runtime, "node_modules/.pnpm/pkg/node_modules/pkg/index.js"), "");
  await symlink(".pnpm/pkg/node_modules/pkg", join(runtime, "node_modules/pkg"));
  await symlink("pkg/index.js", join(runtime, "node_modules/.pnpm/pkg/node_modules/entry.js"));
  await symlink("node_modules/pkg", join(runtime, "filtered"));
  // The same copy @electron/packager performs with derefSymlinks: false.
  await cp(source, output, {
    recursive: true,
    dereference: false,
    filter: (name) => !name.endsWith("/filtered"),
  });
  assert.equal(
    await readlink(join(output, "host/runtime/tot-chat/node_modules/pkg")),
    join(runtime, "node_modules/.pnpm/pkg/node_modules/pkg"),
  );

  await restoreSymlinks(source, output);

  const copied = join(output, "host/runtime/tot-chat");
  assert.equal(await readlink(join(copied, "node_modules/pkg")), ".pnpm/pkg/node_modules/pkg");
  assert.equal(
    await readlink(join(copied, "node_modules/.pnpm/pkg/node_modules/entry.js")),
    "pkg/index.js",
  );
  await assert.rejects(lstat(join(copied, "filtered")), { code: "ENOENT" });
});
