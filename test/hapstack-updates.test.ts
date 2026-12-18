import { T3 } from "../src/t3.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.ts";
import { Engine } from "../src/engine.ts";
import {
  HapstackUpdates,
  HAPSTACK_REPOSITORY,
  nativeHapstackCompatible,
  safeBundlePath,
} from "../src/hapstack-updates.ts";

function bundle(version: string, providerVersion = version) {
  return new Map(
    Object.entries({
      "plugin.json": JSON.stringify({ name: "hapstack", version, repository: HAPSTACK_REPOSITORY }),
      "package.json": JSON.stringify({ name: "hapstack", version }),
      ".claude-plugin/plugin.json": JSON.stringify({ name: "hapstack", version: providerVersion }),
      "skills/hap-mode/SKILL.md": "[Runtime](references/runtime.md)",
      "skills/hap-mode/references/runtime.md":
        "Project .agent-workflow/hapstack.md overrides hapstack/config.md. User instructions win.",
      "skills/hap-mode/playbooks/bug-fix.md": "Scoped bug fix.",
      "skills/setup-hapstack/references/configuration.md": "Project settings override global.",
      LICENSE: "MIT",
    }).map(([name, text]) => [name, Buffer.from(text)]),
  );
}

test("atomic Hapstack advance pins new requests, keeps in-flight pins, survives restart and rolls back failures", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-hapstack-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let commit = "a".repeat(40),
    version = "0.9.5",
    offline = false,
    incompatible = false;
  const transport = {
    resolve: async () => {
      if (offline) throw new Error("Offline");
      return commit;
    },
    download: async () => bundle(version, incompatible ? "0.0.1" : version),
  };
  const manager = new HapstackUpdates(store, dir, () => {}, transport);
  const engine = new Engine(store, new T3(store), () => {}, { hapstackManager: manager });
  const old = engine.bundleFor("active-request");
  await manager.check();
  assert.equal(manager.current().version, "0.9.5");
  assert.equal(engine.bundleFor("new-request").commit, commit);
  assert.deepEqual(engine.bundleFor("active-request"), old);
  const again = new HapstackUpdates(store, dir, () => {}, transport);
  assert.equal(again.current().commit, commit);
  offline = true;
  await again.check();
  assert.equal(again.view().update.status, "check_failed");
  assert.equal(again.current().version, "0.9.5");
  offline = false;
  commit = "b".repeat(40);
  version = "0.9.6";
  incompatible = true;
  await again.check();
  assert.equal(again.view().update.status, "incompatible");
  assert.equal(again.current().version, "0.9.5");
  incompatible = false;
  await again.check();
  assert.equal(again.current().version, "0.9.6");
  writeFileSync(join(again.current().root, "skills/hap-mode/SKILL.md"), "corrupted");
  const recovered = new HapstackUpdates(store, dir, () => {}, transport);
  assert.equal(recovered.current().version, "0.9.5");
  assert.equal(recovered.view().update.status, "check_failed");
});

test("native reuse requires exact version and commit; unsafe bundle paths are rejected", () => {
  const active = { version: "0.9.5", commit: "a".repeat(40) };
  assert.equal(nativeHapstackCompatible(active, active), true);
  assert.equal(nativeHapstackCompatible(active, { version: "0.9.5" }), false);
  assert.equal(nativeHapstackCompatible(active, { ...active, commit: "b".repeat(40) }), false);
  assert.equal(safeBundlePath("../outside"), false);
  assert.equal(safeBundlePath("/etc/passwd"), false);
  assert.equal(safeBundlePath("skills/../../outside"), false);
  assert.equal(safeBundlePath("skills/hap-mode/SKILL.md"), true);
});

test("startup checks ignore an obsolete installation hold and preserve active task pins", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-hapstack-pin-"));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let commit = "a".repeat(40),
    version = "0.9.1",
    resolves = 0;
  const transport = {
    resolve: async () => {
      resolves++;
      return commit;
    },
    download: async () => bundle(version),
  };
  await new HapstackUpdates(store, dir, () => {}, transport).check();
  const engine = new Engine(store, new T3(store), () => {}, {
    hapstackManager: new HapstackUpdates(store, dir, () => {}, transport),
  });
  const activeTask = engine.bundleFor("active-request");
  store.set("hapstack-pin", commit);
  commit = "b".repeat(40);
  version = "0.9.3";
  const restarted = new HapstackUpdates(store, dir, () => {}, transport);
  const advanced = await restarted.check();
  assert.equal(advanced.version, "0.9.3");
  assert.equal(advanced.commit, "b".repeat(40));
  assert.equal(advanced.update.automatic, true);
  assert.equal(resolves, 2);
  const restoredEngine = new Engine(store, new T3(store), () => {}, { hapstackManager: restarted });
  assert.deepEqual(restoredEngine.bundleFor("active-request"), activeTask);
  assert.equal(restoredEngine.bundleFor("new-request").commit, "b".repeat(40));
});

test("the bundled release does not download again and cannot be downgraded", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-hapstack-offline-"));
  const store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  let commit = "49d3875f16c94025d5bbe041ec626e54151878b6";
  let downloads = 0;
  const manager = new HapstackUpdates(store, dir, () => {}, {
    resolve: async () => commit,
    download: async () => { downloads++; return bundle("0.8.0"); },
  });
  assert.equal(manager.current().version, "0.9.0");
  assert.equal((await manager.check()).update.status, "up_to_date");
  assert.equal(downloads, 0);
  commit = "c".repeat(40);
  assert.equal((await manager.check()).update.status, "incompatible");
  assert.equal(manager.current().version, "0.9.0");
  assert.equal(downloads, 1);
});
