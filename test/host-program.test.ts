import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertDistributionTree, assertDistributionEntries, assertNoInlineSourceMap } from "../scripts/packaged-source-maps.ts";

test("host distribution rejects leaked source, archives and inline maps", async (t) => {
  const output = await mkdtemp(join(tmpdir(), "tot-distribution-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  await mkdir(join(output, "scripts"));
  for (const name of ["server.ts", "app/dist/index.cjs.map", "runtime/source.zip", ".env.local"])
    assert.throws(() => assertDistributionEntries([name]));
  await writeFile(join(output, "scripts/host-install.ts"), "const leaked: string = 'source';");
  await assert.rejects(assertDistributionTree(output), /Source or uninspected archive/);
  assert.throws(() => assertNoInlineSourceMap("app.js", Buffer.from("//# sourceMappingURL=data:application/json,{}")));
});
