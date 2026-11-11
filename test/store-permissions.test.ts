import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";

test("sqlite sidecars stay private when the process umask is loose", (t) => {
  const previous = process.umask(0o022);
  t.after(() => process.umask(previous));
  const directory = mkdtempSync(join(tmpdir(), "tot-store-mode-"));
  const store = new Store(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("secret", "token");
  for (const name of ["tot.sqlite", "tot.sqlite-wal", "tot.sqlite-shm"]) {
    const mode = statSync(join(directory, name)).mode & 0o777;
    assert.equal(mode, 0o600, name);
  }
});
