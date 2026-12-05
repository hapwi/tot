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
  const totLicense = join(source, "tot-license");
  await writeFile(totLicense, "Tot license");
  await writeFile(join(source, "LICENSE"), "Upstream license");
  const claude = join(server, "node_modules/@anthropic-ai/claude-agent-sdk");
  await mkdir(claude, { recursive: true });
  await writeFile(join(claude, "LICENSE.md"), "SDK notice");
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
  await writeFile(join(server, "dist/bin.mjs.map"), "{}");
  for (const [name, dependencies] of [
    ["alpha", { shared: "1.0.0", "node-pty": "1.0.0" }],
    ["beta", { shared: "1.0.0" }],
    ["shared", {}],
    ["node-pty", {}],
    ["native-for-mac", {}],
    ["native-for-linux", {}],
    ["native-for-intel", {}],
  ] as const) {
    const directory = join(source, "node_modules", name);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "package.json"),
      JSON.stringify({
        name,
        version: "1.0.0",
        dependencies,
        optionalDependencies:
          name === "alpha"
            ? {
                absent: "1.0.0",
                "native-for-mac": "1.0.0",
                "native-for-linux": "1.0.0",
                "native-for-intel": "1.0.0",
              }
            : {},
        ...(name.startsWith("native-for-")
          ? {
              os: [name === "native-for-linux" ? "linux" : "darwin"],
              cpu: [name === "native-for-intel" ? "x64" : "arm64"],
            }
          : {}),
      }),
    );
    await writeFile(join(directory, "index.js"), `module.exports = ${JSON.stringify(name)};`);
  }
  for (const path of [
    "prebuilds/darwin-arm64",
    "prebuilds/darwin-x64",
    "prebuilds/win32-arm64",
    "third_party/conpty",
  ]) {
    const directory = join(source, "node_modules/node-pty", path);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "binary"), "fixture");
  }
  await writeFile(join(source, "node_modules/alpha/LICENSE.md"), "External dependency license");
  await writeFile(join(source, "node_modules/alpha/index.d.ts"), "export {};");
  await writeFile(join(source, "node_modules/alpha/index.d.ts.map"), "{}");
  await writeFile(join(source, "node_modules/alpha/index.d.cts.map"), "{}");
  await writeFile(join(source, "node_modules/alpha/index.js.map"), "{}");
  const target = { platform: "darwin", arch: "arm64" };
  await writeFile(
    join(server, "dist/inline.mjs"),
    "export {};\n//# sourceMappingURL=data:application/json;base64,e30=",
  );
  await assert.rejects(
    packageRuntime(source, server, join(source, "rejected"), totLicense, target),
    /contains an inline source map: dist\/inline.mjs/,
  );
  await rm(join(server, "dist/inline.mjs"));
  const copied = await packageRuntime(source, server, destination, totLicense, target);
  assert.deepEqual(copied.map((entry) => entry.name).sort(), [
    "alpha",
    "beta",
    "native-for-mac",
    "node-pty",
    "shared",
  ]);
  assert.equal(
    await readFile(join(destination, "dist/bin.mjs"), "utf8"),
    "export const pinned = true;",
  );
  assert.equal(await readFile(join(destination, "LICENSE"), "utf8"), "Tot license");
  assert.equal(await readFile(join(destination, "LICENSE.upstream"), "utf8"), "Upstream license");
  assert.equal(await readFile(join(destination, "Claude-Agent-SDK-LICENSE.md"), "utf8"), "SDK notice");
  const alpha = await realpath(join(destination, "node_modules/alpha"));
  assert.equal(await readFile(join(alpha, "LICENSE.md"), "utf8"), "External dependency license");
  await access(join(alpha, "index.d.ts"));
  await access(join(alpha, "index.js.map"));
  for (const name of ["index.d.ts.map", "index.d.cts.map"])
    await assert.rejects(access(join(alpha, name)), { code: "ENOENT" });
  const beta = await realpath(join(destination, "node_modules/beta"));
  const shared = await realpath(join(destination, "node_modules/shared"));
  assert.equal(await realpath(join(alpha, "node_modules/shared")), shared);
  assert.equal(await realpath(join(beta, "node_modules/shared")), shared);
  await assert.rejects(access(join(destination, "node_modules/excluded")));
  await assert.rejects(access(join(alpha, "node_modules/absent")));
  await assert.rejects(access(join(alpha, "node_modules/native-for-linux")), { code: "ENOENT" });
  await assert.rejects(access(join(alpha, "node_modules/native-for-intel")), { code: "ENOENT" });
  await assert.rejects(access(join(destination, "dist/bin.mjs.map")), { code: "ENOENT" });
  const pty = await realpath(join(alpha, "node_modules/node-pty"));
  await access(join(pty, "prebuilds/darwin-arm64/binary"));
  for (const path of ["prebuilds/darwin-x64", "prebuilds/win32-arm64", "third_party/conpty"])
    await assert.rejects(access(join(pty, path)), { code: "ENOENT" });
});
