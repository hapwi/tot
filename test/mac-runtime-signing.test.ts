import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
  const unknown = join(f.host, "runtime/tot-chat/unknown.node");
  await writeFile(unknown, "unknown");
  await assert.rejects(signMacHostBinaries(f.host, [unknown], sign), /unexpected.*unknown.node/);
  const m = chatRuntimeArtifact(await readFile(f.manifest, "utf8"));
  assert.deepEqual(m.files, f.files);
});

test("every pinned path through a directory symlink gets the same final hash", async (t) => {
  const f = await fixture(t);
  const distribution = join(f.host, "runtime/tot-chat");
  await mkdir(join(distribution, "actual"));
  await writeFile(join(distribution, "actual/addon.node"), "original");
  await symlink("actual", join(distribution, "alias"), "dir");
  const original = chatRuntimeArtifact(await readFile(f.manifest, "utf8"));
  original.files["actual/addon.node"] = hash("original");
  original.files["alias/addon.node"] = hash("original");
  original.links.alias = "actual";
  original.distributionSha256 = hash(JSON.stringify(runtimeManifest(original)));
  await writeFile(f.manifest, JSON.stringify(original));
  await signMacHostBinaries(f.host, [join(distribution, "actual/addon.node")], (file) =>
    writeFileSync(file, "signed"));
  const updated = chatRuntimeArtifact(await readFile(f.manifest, "utf8"));
  assert.equal(updated.files["actual/addon.node"], hash("signed"));
  assert.equal(updated.files["alias/addon.node"], hash("signed"));
  assert.equal(updated.files["helper.node"], hash("original"));
  assert.equal(updated.distributionSha256, hash(JSON.stringify(runtimeManifest(updated))));
});
