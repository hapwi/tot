import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, access, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { sourceIdentity } from "../src/source-identity.ts";

test("installed hosts start their verified bundled engine without another dependency copy", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-bundled-engine-"));
  const directory = join(root, "private-state");
  const store = new Store(directory);
  const unit = join(root, "supervisor/tot-chat.service");
  let starts = 0;
  let stops = 0;
  Reflect.set(globalThis, "__totBundledEngine", {
    serviceFile: () => unit,
    supervisorDirectory: () => join(root, "supervisor"),
    supervisorSpecText: JSON.stringify,
    serviceStart: async () => {
      starts++;
    },
    serviceStop: async () => {
      stops++;
    },
    serviceReload: async () => {},
    serviceStatus: async () => "inactive",
    serviceStoppedAfterInterrupt: async () => true,
    launchAgent: () => "unused",
  });
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.endsWith("/chat/runtime.ts") && specifier.endsWith("/host-service.ts"))
        return next(
          "data:text/javascript,export const {serviceFile,supervisorDirectory,supervisorSpecText,serviceStart,serviceStop,serviceReload,serviceStatus,serviceStoppedAfterInterrupt,launchAgent}=globalThis.__totBundledEngine;",
          context,
        );
      return next(specifier, context);
    },
  });
  t.after(async () => {
    hooks.deregister();
    Reflect.deleteProperty(globalThis, "__totBundledEngine");
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const distribution = join(root, "runtime/tot-chat");
  for (const path of [distribution, join(root, "src"), join(root, "out")])
    await mkdir(path, { recursive: true });
  await writeFile(join(root, "src/server.ts"), "export {};");
  await writeFile(join(root, "package.json"), '{"version":"0.17.6"}');
  const sourceCommit = "a".repeat(40);
  await writeFile(
    join(root, "tot-host-release.json"),
    JSON.stringify({
      product: "Tot",
      version: "0.17.6",
      sourceCommit,
      sourceDigest: sourceIdentity(root).sourceDigest,
    }),
  );
  await writeFile(join(distribution, "entry.mjs"), "export {};");
  await writeFile(join(distribution, "dependency.mjs"), "accepted dependency");
  const manifest = {
    files: { "entry.mjs": hash("export {};"), "dependency.mjs": hash("accepted dependency") },
    links: {},
  };
  await writeFile(
    join(root, "out/tot-chat-artifact.json"),
    JSON.stringify({
      ...manifest,
      product: "Tot Chat",
      version: "0.17.6",
      distribution: "runtime/tot-chat",
      distributionSha256: hash(JSON.stringify(manifest)),
      entryRelative: "entry.mjs",
      entry: "entry.mjs",
      node: process.execPath,
      sourceDirectory: root,
      upstreamCommit: sourceCommit,
      archiveSha256: "b".repeat(64),
      patchSha256: "c".repeat(64),
      entrySha256: hash("export {};"),
      lockSha256: "d".repeat(64),
      sourceCommit,
      sourceDirty: false,
      platform: process.platform,
      arch: process.arch,
    }),
  );
  // No process is launched: service calls and the backend descriptor are isolated fixtures.
  store.set("chat-t3-runtime", { phase: "ready" } as never);
  let probes = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++probes === 1) throw new DOMException("Recovering", "TimeoutError");
    return Response.json({
      environmentId: "same-engine",
      orchestrationProtocolVersion: 2,
    });
  });
  const { TotChatRuntime } = await import("../src/chat/runtime.ts");
  const runtime = new TotChatRuntime(store, directory, root);
  await runtime.install({ bundledDistribution: true });
  assert.equal(probes, 2);
  const installed = store.get("chat-t3-runtime")!;
  assert.equal(installed.distribution, distribution);
  assert.equal(installed.manifestPath, join(root, "out/tot-chat-artifact.json"));
  const service = JSON.parse(await readFile(unit, "utf8"));
  assert.equal(service.args[0], installed.executable);
  assert.equal(service.environment.TMPDIR, join(directory, "chat/tmp"));
  assert.equal((await stat(service.environment.TMPDIR)).mode & 0o777, 0o700);
  await assert.rejects(access(join(directory, "chat/runtimes")), { code: "ENOENT" });
  await runtime.start();
  assert.equal(starts, 2);

  // /api/chat/setup follows the packaged installer and must keep its exact running engine.
  const setup = await runtime.install();
  assert.equal(setup.environmentId, installed.environmentId);
  assert.equal(stops, 0, "setup must not replace a freshly installed bundled service");
  assert.equal(starts, 3, "setup still ensures the verified engine has started");
  assert.equal(store.get("chat-t3-runtime")?.distribution, distribution);
  assert.equal(store.get("chat-t3-runtime")?.manifestPath, installed.manifestPath);
  assert.deepEqual(JSON.parse(await readFile(unit, "utf8")), service);
  await assert.rejects(access(join(directory, "chat/runtimes")), { code: "ENOENT" });

  await writeFile(join(distribution, "dependency.mjs"), "tampered dependency");
  await assert.rejects(runtime.install(), /pinned Tot Chat runtime file changed/);
  await assert.rejects(runtime.start(), /pinned Tot Chat runtime file changed/);
  assert.equal(starts, 3, "verification still precedes every start");
});
