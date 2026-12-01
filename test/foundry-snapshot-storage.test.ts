import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { exportPatch, materialize, saveBytes, saveSnapshot, snapshotRecord } from "../foundry/snapshots.ts";
import { Store } from "../src/store.ts";

test("legacy roots, branches and checkpointed deltas survive reopening and export the same Git changes", (t) => {
  const root = mkdtempSync(join(tmpdir(), "foundry-snapshot-storage-"));
  const directory = join(root, "data");
  let store = new Store(directory);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const blob = saveBytes(store, Buffer.from("base\n"));
  const files = Array.from({ length: 100 }, (_, i) => ({ path: "f" + i, mode: 0o644, blob }));
  const metadata = { actor: "worker", runId: "test", reason: "test" };
  store.set("project-version:snapshot:old", { ...metadata, parent: null, files });
  let parent = "old";
  let fork = "";
  for (let i = 0; i < 38; i++) {
    const changed = saveBytes(store, Buffer.from("revision " + i));
    const tree = [...files.slice(1), { path: "new", mode: 0o755, blob: changed }];
    parent = saveSnapshot(store, { ...metadata, parent, files: tree });
    if (i === 0) fork = parent;
  }
  const deltas = store.statement("SELECT COUNT(*) AS count FROM project_versions WHERE json_type(value, '$.changed') = 'array'").get();
  assert.equal(deltas?.count, 37);
  const sibling = saveSnapshot(store, { ...metadata, parent: fork, files: [] });
  store.close();
  store = new Store(directory);
  assert.equal(snapshotRecord(store, "old").files.length, 100);
  assert.deepEqual(snapshotRecord(store, sibling).files, []);
  const working = materialize(store, "old", root);
  const patch = exportPatch(store, "old", parent, root);
  execFileSync("git", ["apply", patch], { cwd: working });
  assert.equal(readFileSync(join(working, "new"), "utf8"), "revision 37");
  assert.ok(statSync(join(working, "new")).mode & 0o111);
  assert.equal(existsSync(join(working, "f0")), false);
  assert.equal(readFileSync(join(working, "f1"), "utf8"), "base\n");
  mkdirSync(join(root, "fork"));
  assert.equal(readFileSync(join(materialize(store, fork, join(root, "fork")), "new"), "utf8"), "revision 0");
});
