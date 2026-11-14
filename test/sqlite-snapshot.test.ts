import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { snapshotDatabase } from "../src/sqlite-snapshot.ts";

for (const wal of [false, true])
  test(`update snapshots preserve ${wal ? "uncheckpointed WAL" : "stopped database"} data independently`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "tot-snapshot-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const source = join(directory, "state.sqlite");
    const copy = join(directory, "snapshot.sqlite");
    const db = new DatabaseSync(source);
    if (wal) db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
    db.exec("CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('before update');");
    if (!wal) db.close();
    else assert.ok((await stat(source + "-wal")).size > 0);
    await snapshotDatabase(source, copy, true);
    const restored = new DatabaseSync(copy);
    assert.deepEqual(
      restored
        .prepare("SELECT value FROM fixture")
        .all()
        .map((row) => row.value),
      ["before update"],
    );
    restored.exec("UPDATE fixture SET value='rollback copy';");
    restored.close();
    const original = wal ? db : new DatabaseSync(source);
    assert.equal(original.prepare("SELECT value FROM fixture").get()?.value, "before update");
    original.close();
    assert.equal((await stat(copy)).mode & 0o777, 0o600);
  });
