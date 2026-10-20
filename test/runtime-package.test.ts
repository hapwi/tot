import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, realpath, access, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRuntime } from "../scripts/tot-chat-runtime-package.ts";

test("runtime packaging copies only the frozen dependency graph, shares repeated packages and preserves optional peers", async (t) => {
  const source = await mkdtemp(join(tmpdir(), "tot-runtime-graph-"));
  t.after(() => rm(source, { recursive: true, force: true }));
  const server = join(source, "apps/server"),
    destination = join(source, "packaged");
  await mkdir(join(source, "scripts/lib"), { recursive: true });
  await writeFile(join(source, "package.json"), '{"type":"module"}');
  await writeFile(
    join(source, "scripts/lib/cli-external-packages.ts"),
    `export const selectCliRuntimeExternalDependencies = deps => ({ alpha: deps.alpha, beta: deps.beta }); export const isExternalCliDependency = () => true;`,
  );
  await mkdir(join(server, "dist"), { recursive: true });
  await writeFile(
    join(server, "package.json"),
    JSON.stringify({
      name: "t3",
      version: "pinned",
      dependencies: { alpha: "1.0.0", beta: "1.0.0", excluded: "1.0.0" },
    }),
  );
  await writeFile(join(server, "dist/bin.mjs"), "export const pinned = true;");
  for (const [name, dependencies] of [
    ["alpha", { shared: "1.0.0" }],
    ["beta", { shared: "1.0.0" }],
    ["shared", {}],
  ] as const) {
    const directory = join(source, "node_modules", name);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "package.json"),
      JSON.stringify({
        name,
        version: "1.0.0",
        dependencies,
        optionalDependencies: { absent: "1.0.0" },
      }),
    );
    await writeFile(join(directory, "index.js"), `module.exports = ${JSON.stringify(name)};`);
  }
  const copied = await packageRuntime(source, server, destination);
  assert.deepEqual(copied.map((entry) => entry.name).sort(), ["alpha", "beta", "shared"]);
  assert.equal(
    await readFile(join(destination, "dist/bin.mjs"), "utf8"),
    "export const pinned = true;",
  );
  const alpha = await realpath(join(destination, "node_modules/alpha"));
  const beta = await realpath(join(destination, "node_modules/beta"));
  const shared = await realpath(join(destination, "node_modules/shared"));
  assert.equal(await realpath(join(alpha, "node_modules/shared")), shared);
  assert.equal(await realpath(join(beta, "node_modules/shared")), shared);
  await assert.rejects(access(join(destination, "node_modules/excluded")));
  await assert.rejects(access(join(alpha, "node_modules/absent")));
});
