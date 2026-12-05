import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { HostAppUpdates } from "../src/host-app-update.ts";
import { migrationManifestFromSource, stableHostMigrationBlocker } from "../src/host-update-compatibility.ts";

test("Stable return refuses migrated or forked native state without changing either database", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-stable-return-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "userdata"));
  const manifest = join(dir, "tot-chat-migrations.json");
  const current = migrationManifestFromSource(readFileSync(
    new URL("../backend/apps/server/src/persistence/Migrations.ts", import.meta.url), "utf8",
  ));
  const [head, headName] = current.at(-1)!;
  const future = head + 1;
  writeFileSync(manifest, JSON.stringify(current));
  const native = new DatabaseSync(join(dir, "userdata/statev2.sqlite"));
  const tot = new DatabaseSync(join(dir, "tot.sqlite"));
  t.after(() => { native.close(); tot.close(); });
  native.exec("PRAGMA journal_mode=WAL; CREATE TABLE effect_sql_migrations(migration_id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE threads(id TEXT); INSERT INTO threads VALUES ('native-thread')");
  tot.exec("CREATE TABLE messages(id TEXT); INSERT INTO messages VALUES ('tot-conversation')");
  const apply = native.prepare("INSERT INTO effect_sql_migrations VALUES (?,?)");
  for (const entry of current) apply.run(...entry);
  const commit = "a".repeat(40), target = "b".repeat(40);
  const runtime = { baseDir: dir, sourceCommit: commit };
  const records = new Map<string, unknown>();
  const host = new HostAppUpdates(
    { get: (key: string) => records.get(key), set: (key: string, value: unknown) => { records.set(key, value); } } as never,
    "1.11.4", async () => ({ version: "1.11.5" }), Date.now, () => true, () => commit,
    () => stableHostMigrationBlocker(manifest, commit, runtime),
  );
  records.set("pairing:instanceId", "fixture-host");
  const latest = { id: "desktop", version: "1.11.4", sourceCommit: commit, installedChannel: "latest", instanceId: "fixture-host" };
  const switchRequest = { ...latest, localTarget: "1.11.4", localTargetCommit: commit, localReturnToStable: true };

  assert.equal(host.controller(latest).available, false);
  assert.throws(() => host.controller({ ...switchRequest, instanceId: "another-host" }), /host changed/);
  assert.throws(() => host.controller({ ...switchRequest, localTargetCommit: target }), /newer exact Tot build/);
  assert.throws(() => host.controller({ ...switchRequest, localTarget: "1.11.3" }), /newer exact Tot build/);
  native.prepare("UPDATE effect_sql_migrations SET name=? WHERE migration_id=?").run("ForkWithSameHead", head);
  assert.throws(() => host.controller(switchRequest), new RegExp(`migration ${head}.+Keep using Latest`));
  native.prepare("UPDATE effect_sql_migrations SET name=? WHERE migration_id=?").run(headName, head);
  apply.run(future, "FutureSnapshotOnlyMigration");
  assert.throws(() => host.controller(switchRequest), new RegExp(`migration ${future}.+Keep using Latest`));
  assert.equal(host.view().request, null);
  assert.deepEqual(tot.prepare("SELECT id FROM messages").get()?.id, "tot-conversation");
  assert.deepEqual(native.prepare("SELECT id FROM threads").get()?.id, "native-thread");
  assert.equal(native.prepare("SELECT name FROM effect_sql_migrations WHERE migration_id=?").get(future)?.name, "FutureSnapshotOnlyMigration");
  native.prepare("DELETE FROM effect_sql_migrations WHERE migration_id=?").run(future);

  const request = host.controller(switchRequest).request;
  assert.equal(request?.returnToStable, true);
  assert.equal(request?.phase, "installing");
  apply.run(future, "ChangedAfterPreparation");
  assert.throws(() => host.controller({ ...latest, requestId: request?.id, phase: "installing" }), new RegExp(`migration ${future}`));
  native.prepare("DELETE FROM effect_sql_migrations WHERE migration_id=?").run(future);
  assert.equal(host.controller(latest).request?.phase, "installing");
  assert.equal(host.controller({ ...latest, id: "reopened", installedChannel: "stable" }).request?.phase, "completed");
  assert.equal(stableHostMigrationBlocker(manifest, commit, { ...runtime, sourceCommit: target })?.includes("build could not be verified"), true);
});
