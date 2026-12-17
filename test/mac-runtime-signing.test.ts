import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { signMacHostBinaries } from "../scripts/mac-runtime-signing.ts";
import { chatRuntimeArtifact, runtimeManifest } from "../src/shared/runtime-artifact.ts";

const hash = (bytes: string) => createHash("sha256").update(bytes).digest("hex");

async function fixture(t: TestContext) {
  const host = await mkdtemp(join(tmpdir(), "tot-runtime-signing-"));
  t.after(() => rm(host, { recursive: true, force: true }));
  const runtime = join(host, "runtime/tot-chat");
  const manifest = join(host, "out/tot-chat-artifact.json");
  const native = join(runtime, "helper.node");
  const entry = join(runtime, "entry.mjs");
  const outside = join(host, "node");
  await mkdir(runtime, { recursive: true });
  await mkdir(join(host, "out"));
  await writeFile(native, "original");
  await writeFile(entry, "entry");
  await writeFile(outside, "node");
  const files = { "entry.mjs": hash("entry"), "helper.node": hash("original") };
  const links = { helper: "helper.node" };
  await writeFile(manifest, JSON.stringify({
    product: "Tot Chat", version: "1.2.3", distribution: "runtime/tot-chat",
    entryRelative: "entry.mjs", entry: "runtime/tot-chat/entry.mjs", node: "bin/node",
    files, links, distributionSha256: hash(JSON.stringify({ files, links })),
    upstreamCommit: "upstream", archiveSha256: "archive", patchSha256: "patch",
    entrySha256: files["entry.mjs"], lockSha256: "lock", sourceCommit: "source",
    sourceDirty: false, sourceDirectory: ".", platform: "darwin", arch: "arm64",
  }));
  return { host, native, entry, outside, manifest, files, links };
}

test("the packaged manifest pins nested binaries after signing and retains other hashes", async (t) => {
  const f = await fixture(t);
  const signed: string[] = [];
  await signMacHostBinaries(f.host, [f.outside, f.native], (file) => {
    signed.push(file);
    writeFileSync(file, "signed");
  });
  assert.deepEqual(signed, [f.outside, f.native]);
  const m = chatRuntimeArtifact(await readFile(f.manifest, "utf8"));
  assert.deepEqual(m.files, { ...f.files, "helper.node": hash("signed") });
  assert.deepEqual(m.links, f.links);
  assert.equal(m.entrySha256, f.files["entry.mjs"]);
  assert.equal(m.distributionSha256, hash(JSON.stringify(runtimeManifest(m))));
});

test("pre-sign tampering, unexpected binaries and the runtime entry are refused", async (t) => {
  const f = await fixture(t);
  await writeFile(f.native, "tampered");
  const sign = () => assert.fail("invalid runtime must be rejected before any signing");
  await assert.rejects(signMacHostBinaries(f.host, [f.outside, f.native], sign), /unexpected.*helper.node/);
  await assert.rejects(signMacHostBinaries(f.host, [f.entry], sign), /unexpected.*entry.mjs/);
  await assert.rejects(signMacHostBinaries(f.host, [join(f.host, "runtime/tot-chat/unknown.node")], sign), /unexpected.*unknown.node/);
  const m = chatRuntimeArtifact(await readFile(f.manifest, "utf8"));
  assert.deepEqual(m.files, f.files);
});
