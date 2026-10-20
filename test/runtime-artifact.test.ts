import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { TotChatRuntime } from "../src/chat/runtime.ts";
import type { ChatRuntimeArtifact } from "../src/shared/runtime-artifact.ts";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "tot-runtime-artifact-"));
  const store = new Store(join(root, "state"));
  const distribution = join(root, "distribution");
  mkdirSync(distribution);
  mkdirSync(join(root, "out"));
  const entry = join(distribution, "entry.mjs");
  writeFileSync(entry, "export {};");
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const artifact: ChatRuntimeArtifact = {
    product: "Tot Chat",
    version: "0.4.0-alpha.7",
    distribution,
    files: { "entry.mjs": hash("export {};") },
    links: {},
    distributionSha256: "",
    entryRelative: "entry.mjs",
    entry,
    node: process.execPath,
    upstreamCommit: "a".repeat(40),
    archiveSha256: "a".repeat(64),
    patchSha256: "b".repeat(64),
    entrySha256: hash("export {};"),
    lockSha256: "c".repeat(64),
    sourceCommit: "d".repeat(40),
    sourceDirty: false,
    sourceDirectory: root,
    platform: "linux",
    arch: "x64",
  };
  const save = () => {
    artifact.distributionSha256 = hash(
      JSON.stringify({ files: artifact.files, links: artifact.links }),
    );
    writeFileSync(join(root, "out/tot-chat-artifact.json"), JSON.stringify(artifact));
  };
  return {
    root,
    store,
    artifact,
    save,
    runtime: new TotChatRuntime(store, join(root, "state"), root),
  };
}

test("runtime install preserves the current runtime when the source is dirty or packaged bytes changed", async (t) => {
  const f = fixture(t);
  const installed = {
    phase: "ready",
    environmentId: "same-environment",
    sourceCommit: "existing-commit",
  };
  f.store.set("chat-t3-runtime", installed);
  f.artifact.sourceDirty = true;
  f.save();
  await assert.rejects(f.runtime.install(), /exact clean Tot Chat fork/);
  f.artifact.sourceDirty = false;
  f.save();
  writeFileSync(join(f.artifact.distribution, "entry.mjs"), "changed");
  await assert.rejects(f.runtime.install(), /exact clean Tot Chat fork/);
  assert.deepEqual(f.store.get("chat-t3-runtime"), installed);
});

test("runtime install rejects a changed dependency and an escaping dependency link before service operations", async (t) => {
  const f = fixture(t);
  f.artifact.files["dependency.mjs"] = hash("accepted");
  writeFileSync(join(f.artifact.distribution, "dependency.mjs"), "changed");
  f.save();
  await assert.rejects(f.runtime.install(), /pinned Tot Chat runtime file changed/);
  writeFileSync(join(f.artifact.distribution, "dependency.mjs"), "accepted");
  f.artifact.links.escape = "../outside";
  symlinkSync("../outside", join(f.artifact.distribution, "escape"));
  f.save();
  await assert.rejects(f.runtime.install(), /dependency link left/);
  assert.equal(f.store.get("chat-t3-runtime"), null);
});
