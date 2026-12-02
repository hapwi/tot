import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { rememberProjectActivity, savedProjectActivity, sortProjectChannels } from "../src/project-recency.ts";
import { Store } from "../src/store.ts";

test("visits and worker updates share a persistent order scoped to their host", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-project-recency-"));
  let store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const projects = ["C", "B", "A"].map((id) => ({ id, projectId: id, name: id }));
  const order = () => sortProjectChannels([...projects], savedProjectActivity(store, "host")).map((p) => p.name);
  const record = (latestByProject: Record<string, string>, environmentId = "host") =>
    rememberProjectActivity(store, { environmentId, latestByProject });
  assert.deepEqual(order(), ["A", "B", "C"]);
  record({ C: "2026-12-01T10:00:00Z" });
  record({ B: "2026-12-01T11:00:00Z" });
  assert.deepEqual(order(), ["B", "C", "A"]);
  assert.equal(record({ B: "2026-12-01T09:00:00Z", A: "invalid" }).changed, false);
  record({ C: "2026-12-01T12:00:00Z" });
  record({ A: "2026-12-01T13:00:00Z" }, "other-host");
  store.close();
  store = new Store(dir);
  assert.deepEqual(order(), ["C", "B", "A"]);
});
