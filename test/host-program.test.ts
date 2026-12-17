import { test } from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compileHost } from "../scripts/host-program.ts";
import { hostBundleFiles } from "../scripts/host-bundle.ts";
import { assertDistributionTree, assertDistributionEntries, assertNoInlineSourceMap } from "../scripts/packaged-source-maps.ts";

test("packaged host starts from compiled entries with matching runtime paths", async (t) => {
  const root = resolve(import.meta.dirname, "..");
  const output = await mkdtemp(join(tmpdir(), "tot-compiled-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  await compileHost(root, output, hostBundleFiles(root));
  await assertDistributionTree(output);
  for (const entry of ["src/server.js", "scripts/host-install.js",
    "src/shared-skills-cli.js", "src/chat/browser-runtime.js", "src/service-lease.js", "src/shared/browser-duplex.js",
    "src/shared/browser-transport.js"]) await access(join(output, entry));
  for (const legacy of ["src/theme-init.js", "public/push-worker.js", "public/app.js", "public/index.html"])
    await assert.rejects(access(join(output, legacy)), { code: "ENOENT" });
  assert.ok(hostBundleFiles(root).includes("public/assets/tot-marble.png"));
  assert.ok(!hostBundleFiles(root).some((name) => name.startsWith("public/assets/pwa/")));
  assert.match(await readFile(join(output, "scripts/host-install.js"), "utf8"), /src\/server\.js/);
  for (const name of ["server.ts", "app/dist/index.cjs.map", "runtime/source.zip", ".env.local"])
    assert.throws(() => assertDistributionEntries([name]));
  await writeFile(join(output, "scripts/host-install.ts"), "const leaked: string = 'source';");
  await assert.rejects(assertDistributionTree(output), /legacy installer/);
  assert.throws(() => assertNoInlineSourceMap("app.js", Buffer.from("//# sourceMappingURL=data:application/json,{}")));
});
