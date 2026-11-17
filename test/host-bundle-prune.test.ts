import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneHostModules } from "../scripts/host-bundle.ts";

async function pkg(dir: string, manifest: Record<string, unknown>, files: string[] = ["index.js"]) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
  for (const file of files) {
    await mkdir(join(dir, file, ".."), { recursive: true });
    await writeFile(join(dir, file), "");
  }
}

test("the host bundle keeps only the host's dependency closure and drops types, maps and docs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-host-prune-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nm = join(root, "node_modules");
  await pkg(root, { dependencies: { ws: "1", "@scope/client": "1", "web-ui-icons": "1" } });
  await pkg(join(nm, "ws"), { dependencies: { "shared-dep": "1" } }, ["index.js", "index.d.ts", "README.md", "LICENSE.md"]);
  await pkg(join(nm, "@scope/client"), { dependencies: { "shared-dep": "2" } }, ["dist/index.js", "dist/index.js.map"]);
  // A version conflict nests a second copy under the dependent package.
  await pkg(join(nm, "@scope/client/node_modules/shared-dep"), {});
  await pkg(join(nm, "shared-dep"), {});
  await pkg(join(nm, "web-ui-icons"), { dependencies: { "icon-data": "1" } });
  await pkg(join(nm, "icon-data"), {});
  await pkg(join(nm, "@ui/only"), {});
  await mkdir(join(nm, ".bin"), { recursive: true });

  const result = await pruneHostModules(root, ["ws", "@scope/client"]);
  assert.equal(result.packages, 4);
  for (const kept of ["ws/index.js", "ws/LICENSE.md", "@scope/client/dist/index.js", "shared-dep/package.json", "@scope/client/node_modules/shared-dep/package.json"])
    assert.ok(existsSync(join(nm, kept)), kept);
  for (const gone of ["web-ui-icons", "icon-data", "@ui", ".bin", "ws/index.d.ts", "ws/README.md", "@scope/client/dist/index.js.map"])
    assert.equal(existsSync(join(nm, gone)), false, gone);
});

test("pruning refuses to ship a host whose declared or installed dependency is missing", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-host-prune-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await pkg(root, { dependencies: { ws: "1" } });
  await assert.rejects(pruneHostModules(root, ["web-push"]), /no longer declares/);
  await assert.rejects(pruneHostModules(root, ["ws"]), /was not installed/);
  await pkg(join(root, "node_modules/ws"), { dependencies: { gone: "1" } });
  await assert.rejects(pruneHostModules(root, ["ws"]), /gone .*is missing/);
});
